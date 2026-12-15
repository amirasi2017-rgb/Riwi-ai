import { apiFetch, apiUrl, clearAuthToken, getApiBase, saveAuthToken, setApiBase, streamChat } from './api.js';
import { TRANSLATIONS, t } from './i18n.js';
import { renderMarkdown } from './markdown.js';

const state = {
  user: null, authMode: 'owner', geminiConfigured: true, serverOnline: true,
  settings: { language: 'fa', assistant_name: 'RIWO AI', personality: 'strategic', custom_instructions: '', auto_memory: true, thinking_level: 'MEDIUM' },
  conversations: [], activeConversationId: null, messages: [], approvals: [],
  pendingAttachments: [], tasks: [], pendingTaskApprovals: [], memories: [], activeView: 'chat', isStreaming: false
};
const $ = (id) => document.getElementById(id);

async function bootstrap() {
  applyLanguage(state.settings.language);
  bindEvents();
  $('setServerUrl').value = localStorage.getItem('riwo_api_base') || '';
  $('serverUrlGroup')?.classList.toggle('hidden', state.user?.role !== 'owner');
  $('adminUsersGroup')?.classList.toggle('hidden', state.user?.role !== 'owner');
  if (state.user?.role === 'owner') loadAdminUsers();
  try {
    const session = await apiFetch('/api/auth/session');
    state.authMode = session.authMode;
    state.geminiConfigured = session.geminiConfigured;
    state.serverOnline = true;
    if (!session.authenticated) { showAuthOverlay(session); return; }
    state.user = session.user;
    await initializeWorkspace();
  } catch {
    state.serverOnline = false;
    $('apiStatusPill').textContent = 'Offline';
    $('geminiWarningBanner').textContent = t(state.settings.language, 'serverOffline');
    $('geminiWarningBanner').classList.remove('hidden');
  }
}

function showAuthOverlay(session) {
  $('authOverlay').classList.remove('hidden');
  $('pinForm').classList.add('hidden'); $('loginForm').classList.add('hidden'); $('registerForm').classList.add('hidden'); $('forgotForm').classList.add('hidden'); $('resetForm').classList.add('hidden');
  const lang = state.settings.language;
  if (session.pinRequired) {
    $('authSubtitle').textContent = t(lang, 'pinPrompt'); $('pinSubmitBtn').textContent = t(lang, 'unlock');
    $('pinForm').classList.remove('hidden');
  } else {
    $('authSubtitle').textContent = t(lang, 'loginPrompt'); $('loginSubmitBtn').textContent = t(lang, 'login');
    $('toggleRegisterBtn').textContent = t(lang, 'noAccount'); $('regSubmitBtn').textContent = t(lang, 'register');
    $('toggleLoginBtn').textContent = t(lang, 'hasAccount'); $('toggleForgotBtn').textContent = t(lang, 'forgotBtn'); $('forgotSubmitBtn').textContent = t(lang, 'sendCode'); $('resetSubmitBtn').textContent = t(lang, 'resetBtn'); $('backToLoginBtn1').textContent = t(lang, 'backToLogin'); $('backToLoginBtn2').textContent = t(lang, 'backToLogin'); $('loginForm').classList.remove('hidden');
  }
}

async function initializeWorkspace() {
  $('authOverlay').classList.add('hidden');
  if (state.authMode === 'multiuser') $('logoutBtn').classList.remove('hidden');
  const isOwner = state.user?.role === 'owner';
  $('adminNavDesktop')?.classList.toggle('hidden', !isOwner);
  $('adminNavMobile')?.classList.toggle('hidden', !isOwner);
  const [{ settings }, convData, tasksData, memData] = await Promise.all([
    apiFetch('/api/settings'), apiFetch('/api/conversations'), apiFetch('/api/tasks'), apiFetch('/api/memories')
  ]);
  state.settings = settings; state.conversations = convData.conversations;
  state.tasks = tasksData.tasks; state.pendingTaskApprovals = tasksData.pendingApprovals; state.memories = memData.memories;
  applyLanguage(settings.language); populateSettingsForm(); renderWarningBanner();
  renderConversations(); renderTasksDashboard(); renderMemories(); updateTaskBadges();
  if (state.conversations.length > 0) await loadConversation(state.conversations[0].id);
  else renderMessages();
}

function applyLanguage(lang) {
  const safeLang = lang === 'en' ? 'en' : 'fa';
  document.documentElement.lang = safeLang;
  document.documentElement.dir = safeLang === 'fa' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(safeLang, el.dataset.i18n); });
  $('chatInput').placeholder = t(safeLang, 'chatPlaceholder');
  $('memoryContentInput').placeholder = t(safeLang, 'memoryPlaceholder');
  if ($('adminSearchInput')) $('adminSearchInput').placeholder = t(safeLang, 'adminSearch');
  $('langToggleTop').textContent = safeLang === 'fa' ? 'FA' : 'EN';
  $('apiStatusPill').textContent = !state.serverOnline ? 'Offline' : (state.geminiConfigured ? 'Gemini Ready' : 'API Key Needed');
  $('activeViewTitle').textContent = state.settings.assistant_name || 'RIWO AI';
  if (state.messages.length === 0) renderMessages();
}

function renderWarningBanner() {
  const banner = $('geminiWarningBanner');
  if (!state.serverOnline) { banner.textContent = t(state.settings.language, 'serverOffline'); banner.classList.remove('hidden'); }
  else if (!state.geminiConfigured) { banner.textContent = t(state.settings.language, 'geminiMissing'); banner.classList.remove('hidden'); }
  else banner.classList.add('hidden');
}

function renderConversations() {
  const container = $('conversationList');
  container.innerHTML = '';
  for (const conv of state.conversations) {
    const item = document.createElement('div');
    item.className = `conv-item ${conv.id === state.activeConversationId ? 'active' : ''}`;
    const titleSpan = document.createElement('span');
    titleSpan.className = 'conv-title'; titleSpan.textContent = conv.title;
    item.appendChild(titleSpan);
    const delBtn = document.createElement('button');
    delBtn.className = 'conv-del'; delBtn.textContent = '✕';
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await apiFetch(`/api/conversations/${conv.id}`, { method: 'DELETE' });
      state.conversations = state.conversations.filter((c) => c.id !== conv.id);
      if (state.activeConversationId === conv.id) {
        state.activeConversationId = state.conversations[0]?.id || null;
        if (state.activeConversationId) await loadConversation(state.activeConversationId);
        else { state.messages = []; state.approvals = []; renderMessages(); }
      }
      renderConversations();
    });
    item.appendChild(delBtn);
    item.addEventListener('click', async () => { await loadConversation(conv.id); switchView('chat'); closeMobileSidebar(); });
    container.appendChild(item);
  }
}

async function loadConversation(id) {
  state.activeConversationId = id; renderConversations();
  const data = await apiFetch(`/api/conversations/${id}/messages`);
  state.messages = data.messages; state.approvals = data.approvals || [];
  renderMessages();
}

function renderMessages() {
  const container = $('chatMessages');
  container.innerHTML = '';
  const lang = state.settings.language;
  if (state.messages.length === 0) {
    const hero = document.createElement('div');
    hero.className = 'welcome-hero';
    hero.innerHTML = `<div class="brand-emblem">R</div><h2>${escapeText(t(lang, 'welcomeTitle'))}</h2><p class="muted">${escapeText(t(lang, 'welcomeSubtitle'))}</p>`;
    const chips = document.createElement('div');
    chips.className = 'prompt-chips';
    for (const p of TRANSLATIONS[lang].prompts) {
      const btn = document.createElement('button');
      btn.className = 'prompt-chip'; btn.textContent = p;
      btn.addEventListener('click', () => { $('chatInput').value = p; $('chatForm').requestSubmit(); });
      chips.appendChild(btn);
    }
    hero.appendChild(chips); container.appendChild(hero); return;
  }

  for (const msg of state.messages) {
    const row = document.createElement('div');
    row.className = `msg-row ${msg.role}`;
    const bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    if (msg.attachmentIds?.length) {
      const attWrap = document.createElement('div');
      attWrap.className = 'msg-attachments';
      for (const attId of msg.attachmentIds) {
        const link = document.createElement('a');
        link.href = apiUrl(`/api/uploads/${attId}`); link.target = '_blank'; link.className = 'msg-att-chip';
        link.textContent = `📎 ${attId.slice(0, 8)}`; attWrap.appendChild(link);
      }
      bubble.appendChild(attWrap);
    }
    const body = document.createElement('div');
    body.className = 'md-body';
    body.innerHTML = msg.role === 'user' ? `<p>${escapeText(msg.content).replace(/\n/g, '<br>')}</p>` : renderMarkdown(msg.content);
    bubble.appendChild(body);
    if (msg.sources?.length) {
      for (const imgItem of msg.sources.filter((s) => s.imageData && s.imageData.startsWith('data:image/'))) {
        const wrap = document.createElement('div');
        wrap.style.cssText = 'margin-top:10px;display:flex;flex-direction:column;gap:8px;';
        const img = document.createElement('img');
        img.src = imgItem.imageData; img.alt = imgItem.prompt || 'RIWO AI';
        img.style.cssText = 'width:100%;max-width:420px;border-radius:14px;border:1px solid var(--border-gold);cursor:pointer;';
        img.addEventListener('click', () => openLightbox(imgItem.imageData));
        const dl = document.createElement('button');
        dl.type = 'button'; dl.className = 'source-chip'; dl.style.cursor = 'pointer';
        dl.textContent = '⬇ دانلود تصویر';
        dl.addEventListener('click', async () => {
          dl.disabled = true;
          try {
            const { downloadPath } = await apiFetch('/api/images/prepare', {
              method: 'POST', body: JSON.stringify({ imageData: imgItem.imageData })
            });
            const url = apiUrl(downloadPath);
            const w = window.open(url, '_blank', 'noopener');
            if (!w) {
              const a = document.createElement('a');
              a.href = url; a.target = '_blank'; a.download = 'riwo-ai-image.jpg';
              document.body.appendChild(a); a.click(); a.remove();
            }
          } catch (err) { alert(err.message); }
          finally { dl.disabled = false; }
        });
        wrap.append(img, dl); bubble.appendChild(wrap);
      }
      const links = msg.sources.filter((s) => s.url);
      if (links.length) {
        const sourcesDiv = document.createElement('div');
        sourcesDiv.className = 'sources-row';
        for (const src of links) {
          const a = document.createElement('a');
          a.className = 'source-chip'; a.href = src.url; a.target = '_blank'; a.rel = 'noopener noreferrer';
          a.textContent = `🔗 ${src.title || src.url}`; sourcesDiv.appendChild(a);
        }
        bubble.appendChild(sourcesDiv);
      }
    }
    if (msg.toolTrace?.length) {
      const details = document.createElement('details');
      details.className = 'tool-trace-details';
      const summary = document.createElement('summary');
      summary.textContent = `${t(lang, 'toolTrace')} (${msg.toolTrace.length})`;
      details.appendChild(summary);
      for (const tr of msg.toolTrace) {
        const item = document.createElement('div');
        item.className = 'tool-trace-item';
        item.textContent = `${tr.ok ? '✓' : '✕'} ${tr.name}: ${tr.summary}`;
        details.appendChild(item);
      }
      bubble.appendChild(details);
    }
    row.appendChild(bubble); container.appendChild(row);
  }
  for (const app of state.approvals.filter((a) => a.status === 'pending')) container.appendChild(createApprovalCard(app, true));
  container.scrollTop = container.scrollHeight;
}

function createApprovalCard(approval, inline = false) {
  const lang = state.settings.language;
  const card = document.createElement('div');
  card.className = `card approval-card ${inline ? 'msg-row' : ''}`;
  card.innerHTML = `<div class="card-top"><div><strong>⚠ ${escapeText(approval.title)}</strong><div class="muted">${escapeText(approval.action_type)}</div></div><span class="badge badge-awaiting_approval">${escapeText(approval.status)}</span></div><p>${escapeText(approval.description)}</p>`;
  if (approval.status === 'pending') {
    const actions = document.createElement('div'); actions.className = 'approval-actions';
    const approveBtn = document.createElement('button'); approveBtn.className = 'btn-gold'; approveBtn.textContent = t(lang, 'approve');
    const rejectBtn = document.createElement('button'); rejectBtn.className = 'btn-danger'; rejectBtn.textContent = t(lang, 'reject');
    approveBtn.addEventListener('click', () => handleApprovalDecision(approval.id, 'approve', approveBtn, rejectBtn));
    rejectBtn.addEventListener('click', () => handleApprovalDecision(approval.id, 'reject', approveBtn, rejectBtn));
    actions.append(approveBtn, rejectBtn); card.appendChild(actions);
  }
  return card;
}

async function handleApprovalDecision(approvalId, decision, btnA, btnB) {
  btnA.disabled = true; btnB.disabled = true;
  try {
    await apiFetch(`/api/approvals/${approvalId}/resolve`, { method: 'POST', body: JSON.stringify({ decision }) });
    if (state.activeConversationId) await loadConversation(state.activeConversationId);
    await refreshTasks();
  } catch (err) { alert(err.message); btnA.disabled = false; btnB.disabled = false; }
}

async function handleSendMessage(e) {
  e.preventDefault();
  if (state.isStreaming) return;
  const text = $('chatInput').value.trim();
  if (!text) return;
  state.isStreaming = true; $('sendBtn').disabled = true;
  $('chatInput').value = ''; $('chatInput').style.height = 'auto';
  const attachmentIds = state.pendingAttachments.map((a) => a.id);
  state.pendingAttachments = []; renderAttachmentPreview();
  const liveBar = $('agentLiveBar'), liveText = $('agentLiveText');
  liveText.textContent = t(state.settings.language, 'thinking'); liveBar.classList.remove('hidden');

  let queue = '', shown = '', streamBubble = null, finalAssistantMsg = null, timer = null;

  const clearTyper = () => {
    if (timer) { clearInterval(timer); timer = null; }
    queue = ''; shown = ''; finalAssistantMsg = null;
    document.getElementById('streamRow')?.remove();
    streamBubble = null;
  };

  const ensureTyper = () => {
    if (!streamBubble) {
      const row = document.createElement('div');
      row.id = 'streamRow'; row.className = 'msg-row assistant';
      streamBubble = document.createElement('div');
      streamBubble.className = 'msg-bubble md-body';
      row.appendChild(streamBubble);
      $('chatMessages').appendChild(row);
    }
    if (!timer) {
      timer = setInterval(() => {
        if (queue.length > 0) {
          const step = Math.max(2, Math.ceil(queue.length / 12));
          shown += queue.slice(0, step);
          queue = queue.slice(step);
          if (streamBubble) {
            streamBubble.innerHTML = renderMarkdown(shown);
            $('chatMessages').scrollTop = $('chatMessages').scrollHeight;
          }
        } else if (finalAssistantMsg) {
          const doneMsg = finalAssistantMsg;
          clearTyper();
          state.messages.push(doneMsg);
          renderMessages();
        }
      }, 22);
    }
  };

  try {
    await streamChat({
      conversationId: state.activeConversationId, message: text, attachmentIds,
      onEvent: async (event, data) => {
        if (event === 'conversation') {
          state.activeConversationId = data.id;
          if (!state.conversations.some((c) => c.id === data.id)) { state.conversations.unshift(data); renderConversations(); }
        } else if (event === 'conversation_updated') {
          const idx = state.conversations.findIndex((c) => c.id === data.id);
          if (idx !== -1) state.conversations[idx] = data; renderConversations();
        } else if (event === 'user_message') {
          state.messages.push(data); renderMessages();
        } else if (event === 'assistant_delta') {
          liveBar.classList.add('hidden');
          ensureTyper();
          queue += (data.delta || '');
        } else if (event === 'assistant_message') {
          if (streamBubble && (queue.length > 0 || shown.length > 0)) {
            finalAssistantMsg = data;
          } else {
            clearTyper(); state.messages.push(data); renderMessages();
          }
        } else if (event === 'tool_start') {
          clearTyper(); liveBar.classList.remove('hidden'); liveText.textContent = `⚡ ${data.name}...`;
        } else if (event === 'task_updated') {
          await refreshTasks();
        } else if (event === 'memory_updated') {
          state.memories.unshift(data); renderMemories();
        } else if (event === 'approval_required') {
          clearTyper(); state.approvals.push(data); renderMessages(); await refreshTasks();
        } else if (event === 'error') {
          clearTyper(); state.messages.push({ role: 'assistant', content: `⚠ ${data.error}` }); renderMessages();
        }
      }
    });
    let guard = 0;
    while (timer && guard++ < 150) await new Promise((r) => setTimeout(r, 30));
    if (finalAssistantMsg) {
      const doneMsg = finalAssistantMsg;
      clearTyper(); state.messages.push(doneMsg); renderMessages();
    }
  } catch (err) {
    clearTyper(); state.messages.push({ role: 'assistant', content: `⚠ ${err.message}` }); renderMessages();
  } finally {
    clearTyper(); state.isStreaming = false; $('sendBtn').disabled = false; liveBar.classList.add('hidden');
  }
}

async function handleFileSelect(e) {
  for (const file of [...(e.target.files || [])]) {
    const fd = new FormData(); fd.append('file', file);
    if (state.activeConversationId) fd.append('conversationId', state.activeConversationId);
    try {
      const { attachment } = await apiFetch('/api/uploads', { method: 'POST', body: fd });
      state.pendingAttachments.push(attachment);
    } catch (err) { alert(err.message); }
  }
  e.target.value = ''; renderAttachmentPreview();
}

function renderAttachmentPreview() {
  const bar = $('attachmentPreviewBar'); bar.innerHTML = '';
  if (state.pendingAttachments.length === 0) { bar.classList.add('hidden'); return; }
  bar.classList.remove('hidden');
  for (const att of state.pendingAttachments) {
    const pill = document.createElement('div'); pill.className = 'att-pill';
    pill.innerHTML = `<span>📎 ${escapeText(att.original_name)}</span>`;
    const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'conv-del'; rm.textContent = '✕';
    rm.addEventListener('click', () => { state.pendingAttachments = state.pendingAttachments.filter((a) => a.id !== att.id); renderAttachmentPreview(); });
    pill.appendChild(rm); bar.appendChild(pill);
  }
}

async function refreshTasks() {
  const data = await apiFetch('/api/tasks');
  state.tasks = data.tasks; state.pendingTaskApprovals = data.pendingApprovals;
  renderTasksDashboard(); updateTaskBadges();
}

function updateTaskBadges() {
  const count = state.tasks.filter((x) => ['pending', 'running', 'awaiting_approval'].includes(x.status)).length;
  for (const b of [$('taskBadgeDesktop'), $('taskBadgeMobile')]) { b.textContent = String(count); b.classList.toggle('hidden', count === 0); }
}

function renderTasksDashboard() {
  const lang = state.settings.language;
  const counts = {
    pending: state.tasks.filter((x) => x.status === 'pending').length,
    running: state.tasks.filter((x) => x.status === 'running' || x.status === 'awaiting_approval').length,
    completed: state.tasks.filter((x) => x.status === 'completed').length,
    failed: state.tasks.filter((x) => x.status === 'failed').length
  };
  $('taskStatsGrid').innerHTML = `
    <div class="stat-card"><div class="stat-value">${counts.pending}</div><div class="stat-label">${t(lang, 'statPending')}</div></div>
    <div class="stat-card"><div class="stat-value">${counts.running}</div><div class="stat-label">${t(lang, 'statRunning')}</div></div>
    <div class="stat-card"><div class="stat-value">${counts.completed}</div><div class="stat-label">${t(lang, 'statCompleted')}</div></div>
    <div class="stat-card"><div class="stat-value">${counts.failed}</div><div class="stat-label">${t(lang, 'statFailed')}</div></div>
  `;
  const appSection = $('pendingApprovalsSection'), appList = $('pendingApprovalsList');
  appList.innerHTML = '';
  if (state.pendingTaskApprovals.length > 0) {
    appSection.classList.remove('hidden');
    for (const app of state.pendingTaskApprovals) appList.appendChild(createApprovalCard(app, false));
  } else appSection.classList.add('hidden');

  const list = $('tasksList'); list.innerHTML = '';
  if (state.tasks.length === 0) { list.innerHTML = `<div class="card muted">${escapeText(t(lang, 'noTasks'))}</div>`; return; }
  for (const task of state.tasks) {
    const card = document.createElement('div'); card.className = 'card';
    card.innerHTML = `<div class="card-top"><div><strong>${escapeText(task.title)}</strong><div class="muted">${escapeText(task.goal)}</div></div><span class="badge badge-${escapeText(task.status)}">${escapeText(task.status)}</span></div>`;
    if (task.steps?.length) {
      const stepsDiv = document.createElement('div'); stepsDiv.className = 'step-list';
      for (const s of task.steps) {
        const item = document.createElement('div'); item.className = 'step-item';
        item.innerHTML = `<span>${s.step_index + 1}. ${escapeText(s.title)}</span><span class="badge badge-${escapeText(s.status)}">${escapeText(s.status)}</span>`;
        stepsDiv.appendChild(item);
      }
      card.appendChild(stepsDiv);
    }
    const delBtn = document.createElement('button'); delBtn.className = 'btn-ghost small-btn'; delBtn.style.marginTop = '10px';
    delBtn.textContent = t(lang, 'delete');
    delBtn.addEventListener('click', async () => { await apiFetch(`/api/tasks/${task.id}`, { method: 'DELETE' }); await refreshTasks(); });
    card.appendChild(delBtn); list.appendChild(card);
  }
}

function renderMemories() {
  const list = $('memoriesList'), lang = state.settings.language; list.innerHTML = '';
  if (state.memories.length === 0) { list.innerHTML = `<div class="card muted">${escapeText(t(lang, 'noMemories'))}</div>`; return; }
  for (const mem of state.memories) {
    const card = document.createElement('div'); card.className = 'card';
    card.innerHTML = `<div class="card-top"><span class="badge badge-awaiting_approval">${escapeText(mem.category)}</span><span class="muted">${new Date(mem.created_at).toLocaleDateString(lang === 'fa' ? 'fa-IR' : 'en-US')}</span></div><p>${escapeText(mem.content)}</p>`;
    const delBtn = document.createElement('button'); delBtn.className = 'btn-danger small-btn'; delBtn.style.marginTop = '10px';
    delBtn.textContent = t(lang, 'delete');
    delBtn.addEventListener('click', async () => { await apiFetch(`/api/memories/${mem.id}`, { method: 'DELETE' }); state.memories = state.memories.filter((m) => m.id !== mem.id); renderMemories(); });
    card.appendChild(delBtn); list.appendChild(card);
  }
}

function populateSettingsForm() {
  $('setServerUrl').value = localStorage.getItem('riwo_api_base') || '';
  $('setLanguage').value = state.settings.language;
  $('setAssistantName').value = state.settings.assistant_name;
  $('setPersonality').value = state.settings.personality;
  $('setThinking').value = state.settings.thinking_level || 'MEDIUM';
  $('setCustomInstructions').value = state.settings.custom_instructions || '';
  $('setAutoMemory').checked = Boolean(state.settings.auto_memory);
}

function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(`view-${viewName}`).classList.add('active');
  document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === viewName));
  if (viewName === 'tasks' && state.serverOnline) refreshTasks();
  if (viewName === 'admin' && state.user?.role === 'owner') loadAdminPanel();
}

function toggleLanguageQuick() {
  const nextLang = state.settings.language === 'fa' ? 'en' : 'fa';
  state.settings.language = nextLang; applyLanguage(nextLang); renderTasksDashboard(); renderMemories(); populateSettingsForm();
  if (state.user) apiFetch('/api/settings', { method: 'PUT', body: JSON.stringify({ language: nextLang }) }).catch(() => {});
}

function openMobileSidebar() { $('sidebar').classList.add('open'); $('sidebarBackdrop').classList.remove('hidden'); }
function closeMobileSidebar() { $('sidebar').classList.remove('open'); $('sidebarBackdrop').classList.add('hidden'); }

function bindEvents() {
  document.querySelectorAll('[data-view]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));
  $('openSidebarBtn').addEventListener('click', openMobileSidebar);
  $('closeSidebarBtn').addEventListener('click', closeMobileSidebar);
  $('sidebarBackdrop').addEventListener('click', closeMobileSidebar);
  $('langToggleTop').addEventListener('click', toggleLanguageQuick);
  $('langToggleSidebar').addEventListener('click', toggleLanguageQuick);

  $('newChatBtn').addEventListener('click', async () => {
    try {
      const { conversation } = await apiFetch('/api/conversations', { method: 'POST', body: JSON.stringify({}) });
      state.conversations.unshift(conversation); await loadConversation(conversation.id); switchView('chat'); closeMobileSidebar();
    } catch (err) { alert(err.message); }
  });
  $('chatForm').addEventListener('submit', handleSendMessage);
  $('chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('chatForm').requestSubmit(); } });
  $('chatInput').addEventListener('input', (e) => { e.target.style.height = 'auto'; e.target.style.height = `${Math.min(e.target.scrollHeight, 150)}px`; });
  $('fileInput').addEventListener('change', handleFileSelect);
  $('refreshTasksBtn').addEventListener('click', refreshTasks);
  $('refreshAdminBtn')?.addEventListener('click', loadAdminPanel);
  $('adminSearchInput')?.addEventListener('input', renderAdminPanel);

  $('addMemoryForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const content = $('memoryContentInput').value.trim();
    if (!content) return;
    const { memory } = await apiFetch('/api/memories', { method: 'POST', body: JSON.stringify({ content, category: $('memoryCategorySelect').value }) });
    state.memories.unshift(memory); $('memoryContentInput').value = ''; renderMemories();
  });

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.user?.role === 'owner') {
      const prevBase = getApiBase();
      const newServerUrl = $('setServerUrl').value.trim().replace(/[/?#\s]+$/, '');
      setApiBase(newServerUrl);
      if (newServerUrl && newServerUrl !== prevBase) { window.location.reload(); return; }
    }
    if (!state.user) { window.location.reload(); return; }
    const { settings } = await apiFetch('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        language: $('setLanguage').value, assistant_name: $('setAssistantName').value,
        personality: $('setPersonality').value, thinking_level: $('setThinking').value,
        custom_instructions: $('setCustomInstructions').value, auto_memory: $('setAutoMemory').checked
      })
    });
    state.settings = settings; applyLanguage(settings.language); renderTasksDashboard(); renderMemories();
    $('settingsSavedMsg').textContent = t(settings.language, 'settingsSaved');
    setTimeout(() => { $('settingsSavedMsg').textContent = ''; }, 3000);
  });

  $('pinForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('authError').textContent = '';
    try {
      const { user, token } = await apiFetch('/api/auth/owner-unlock', { method: 'POST', body: JSON.stringify({ pin: $('pinInput').value }) });
      saveAuthToken(token); state.user = user; await initializeWorkspace();
    } catch (err) { $('authError').textContent = err.message; }
  });
  $('toggleRegisterBtn').addEventListener('click', () => { $('loginForm').classList.add('hidden'); $('registerForm').classList.remove('hidden'); });
  $('toggleLoginBtn').addEventListener('click', () => { $('registerForm').classList.add('hidden'); $('loginForm').classList.remove('hidden'); });
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('authError').textContent = '';
    try {
      const { user, token } = await apiFetch('/api/auth/login', { method: 'POST', body: JSON.stringify({ email: $('loginEmail').value, password: $('loginPassword').value }) });
      saveAuthToken(token); state.user = user; await initializeWorkspace();
    } catch (err) { $('authError').textContent = err.message; }
  });
  $('registerForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('authError').textContent = '';
    try {
      const { user, token } = await apiFetch('/api/auth/register', { method: 'POST', body: JSON.stringify({ name: $('regName').value, email: $('regEmail').value, password: $('regPassword').value }) });
      saveAuthToken(token); state.user = user; await initializeWorkspace();
    } catch (err) { $('authError').textContent = err.message; }
  });
  $('toggleForgotBtn').addEventListener('click', () => { $('loginForm').classList.add('hidden'); $('forgotForm').classList.remove('hidden'); $('authError').textContent = ''; });
  $('backToLoginBtn1').addEventListener('click', () => { $('forgotForm').classList.add('hidden'); $('loginForm').classList.remove('hidden'); $('authError').textContent = ''; });
  $('backToLoginBtn2').addEventListener('click', () => { $('resetForm').classList.add('hidden'); $('loginForm').classList.remove('hidden'); $('authError').textContent = ''; });
  $('forgotForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('authError').textContent = '';
    try {
      const email = $('forgotEmail').value.trim();
      await apiFetch('/api/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) });
      $('resetEmail').value = email;
      $('forgotForm').classList.add('hidden'); $('resetForm').classList.remove('hidden');
      $('authError').style.color = 'var(--success)';
      $('authError').textContent = t(state.settings.language, 'resetSent');
    } catch (err) { $('authError').style.color = 'var(--danger)'; $('authError').textContent = err.message; }
  });
  $('resetForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('authError').textContent = '';
    try {
      await apiFetch('/api/auth/reset-password', { method: 'POST', body: JSON.stringify({ email: $('resetEmail').value.trim(), code: $('resetCode').value.trim(), newPassword: $('resetNewPassword').value }) });
      $('resetForm').classList.add('hidden'); $('loginForm').classList.remove('hidden');
      $('authError').style.color = 'var(--success)';
      $('authError').textContent = t(state.settings.language, 'resetDone');
    } catch (err) { $('authError').style.color = 'var(--danger)'; $('authError').textContent = err.message; }
  });
  $('lightboxCloseBtn')?.addEventListener('click', closeLightbox);
  $('lightboxBody')?.addEventListener('click', (e) => { if (e.target === $('lightboxBody')) closeLightbox(); });
  $('lightboxDownloadBtn')?.addEventListener('click', () => {
    if (activeLightboxImg) downloadImageData(activeLightboxImg, $('lightboxDownloadBtn'));
  });
  $('logoutBtn').addEventListener('click', async () => {
    await apiFetch('/api/auth/logout', { method: 'POST' }); clearAuthToken(); window.location.reload();
  });
}

function escapeText(str) { return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
bootstrap();


let adminData = { users: [], stats: {} };
async function loadAdminPanel() {
  try {
    adminData = await apiFetch('/api/auth/admin/users');
    renderAdminPanel();
  } catch (err) { alert(err.message); }
}

function renderAdminPanel() {
  const lang = state.settings.language;
  const st = adminData.stats || {};
  $('adminStatsGrid').innerHTML = `
    <div class="stat-card"><div class="stat-value">${st.total_users || 0}</div><div class="stat-label">${t(lang, 'statUsers')}</div></div>
    <div class="stat-card"><div class="stat-value">${st.total_conversations || 0}</div><div class="stat-label">${t(lang, 'statConvs')}</div></div>
    <div class="stat-card"><div class="stat-value">${st.total_messages || 0}</div><div class="stat-label">${t(lang, 'statMsgs')}</div></div>
    <div class="stat-card"><div class="stat-value">${st.total_tasks || 0}</div><div class="stat-label">${t(lang, 'statTasks')}</div></div>
  `;

  const q = ($('adminSearchInput')?.value || '').trim().toLowerCase();
  const filtered = (adminData.users || []).filter((u) =>
    !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)
  );

  const list = $('adminUsersCards');
  list.innerHTML = '';
  for (const u of filtered) {
    const card = document.createElement('div');
    card.className = 'card';
    const joined = new Date(u.created_at).toLocaleDateString(lang === 'fa' ? 'fa-IR' : 'en-US');
    card.innerHTML = `
      <div class="card-top">
        <div>
          <strong>${escapeText(u.name)}</strong>
          <div class="muted" dir="ltr" style="text-align:start;">${escapeText(u.email)}</div>
        </div>
        <span class="badge ${u.role === 'owner' ? 'badge-awaiting_approval' : 'badge-completed'}">${escapeText(u.role)}</span>
      </div>
      <div class="muted">${t(lang, 'statConvs')}: ${u.conversation_count || 0} · ${t(lang, 'statMsgs')}: ${u.message_count || 0} · ${joined}</div>
    `;

    if (u.id !== state.user?.id) {
      const actions = document.createElement('div');
      actions.className = 'approval-actions';

      const roleBtn = document.createElement('button');
      roleBtn.className = 'btn-ghost small-btn';
      const nextRole = u.role === 'owner' ? 'user' : 'owner';
      roleBtn.textContent = nextRole === 'owner' ? t(lang, 'makeAdmin') : t(lang, 'makeUser');
      roleBtn.addEventListener('click', async () => {
        await apiFetch(`/api/auth/admin/users/${u.id}/role`, { method: 'PATCH', body: JSON.stringify({ role: nextRole }) });
        await loadAdminPanel();
      });

      const delBtn = document.createElement('button');
      delBtn.className = 'btn-danger small-btn';
      delBtn.textContent = t(lang, 'delete');
      delBtn.addEventListener('click', async () => {
        if (!confirm(t(lang, 'confirmDeleteUser'))) return;
        await apiFetch(`/api/auth/admin/users/${u.id}`, { method: 'DELETE' });
        await loadAdminPanel();
      });

      actions.append(roleBtn, delBtn);
      card.appendChild(actions);
    }
    list.appendChild(card);
  }
}

const __riwoLightboxBound = true;
function ensureLightboxDom() {
  if (document.getElementById('imageLightbox')) return;
  const box = document.createElement('div');
  box.id = 'imageLightbox';
  box.className = 'lightbox hidden';
  box.innerHTML = `
    <div class="lightbox-topbar">
      <button id="lightboxDownloadBtn" type="button" class="btn-gold small-btn">⬇ دانلود تصویر</button>
      <button id="lightboxCloseBtn" type="button" class="icon-btn" aria-label="Close">✕</button>
    </div>
    <div id="lightboxBody" class="lightbox-body"><img id="lightboxImg" alt="RIWO AI" /></div>
  `;
  document.body.appendChild(box);
}

ensureLightboxDom();
document.getElementById('lightboxCloseBtn')?.addEventListener('click', () => {
  document.getElementById('imageLightbox')?.classList.add('hidden');
  const li = document.getElementById('lightboxImg');
  if (li) li.src = '';
});
document.getElementById('lightboxBody')?.addEventListener('click', (e) => {
  if (e.target.id === 'lightboxBody') {
    document.getElementById('imageLightbox')?.classList.add('hidden');
    const li = document.getElementById('lightboxImg');
    if (li) li.src = '';
  }
});
document.getElementById('lightboxDownloadBtn')?.addEventListener('click', async () => {
  const li = document.getElementById('lightboxImg');
  const src = li?.src;
  const btn = document.getElementById('lightboxDownloadBtn');
  if (!src || !btn) return;
  btn.disabled = true;
  try {
    const { downloadPath } = await apiFetch('/api/images/prepare', {
      method: 'POST', body: JSON.stringify({ imageData: src })
    });
    const url = apiUrl(downloadPath);
    const w = window.open(url, '_blank', 'noopener');
    if (!w) {
      const a = document.createElement('a');
      a.href = url; a.target = '_blank'; a.download = 'riwo-ai-image.jpg';
      document.body.appendChild(a); a.click(); a.remove();
    }
  } catch (err) { alert(err.message); }
  finally { btn.disabled = false; }
});

document.getElementById('chatMessages')?.addEventListener('click', (e) => {
  const img = e.target.closest('img');
  if (!img || !img.src) return;
  ensureLightboxDom();
  const li = document.getElementById('lightboxImg');
  const dlBtn = document.getElementById('lightboxDownloadBtn');
  if (li) li.src = img.src;
  if (dlBtn) dlBtn.textContent = state.settings.language === 'en' ? '⬇ Download' : '⬇ دانلود تصویر';
  document.getElementById('imageLightbox')?.classList.remove('hidden');
});
