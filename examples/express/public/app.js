const state = {
  user: null,
  sessionId: null,
  inMemoryBearerToken: null,
  authMode: 'cookie', // 'cookie' | 'bearer'
  notes: [],
  users: [],
  history: [],
};

const el = {
  dbStatusPill: document.getElementById('dbStatusPill'),
  dbStatusText: document.getElementById('dbStatusText'),
  refreshHealthBtn: document.getElementById('refreshHealthBtn'),
  setupBanner: document.getElementById('setupBanner'),
  setupBannerTitle: document.getElementById('setupBannerTitle'),
  setupBannerBody: document.getElementById('setupBannerBody'),

  sessionUserText: document.getElementById('sessionUserText'),
  authModeToggleBtn: document.getElementById('authModeToggleBtn'),
  logoutBtn: document.getElementById('logoutBtn'),
  logoutAllBtn: document.getElementById('logoutAllBtn'),

  registerForm: document.getElementById('registerForm'),
  registerSubmitBtn: document.getElementById('registerSubmitBtn'),
  registerFeedback: document.getElementById('registerFeedback'),
  fillDemoUserBtn: document.getElementById('fillDemoUserBtn'),
  regName: document.getElementById('regName'),
  regEmail: document.getElementById('regEmail'),
  regPassword: document.getElementById('regPassword'),
  regBio: document.getElementById('regBio'),

  loginForm: document.getElementById('loginForm'),
  loginSubmitBtn: document.getElementById('loginSubmitBtn'),
  loginFeedback: document.getElementById('loginFeedback'),
  loginEmail: document.getElementById('loginEmail'),
  loginPassword: document.getElementById('loginPassword'),
  checkMeBtn: document.getElementById('checkMeBtn'),
  testUnauthBtn: document.getElementById('testUnauthBtn'),

  sessionProfileGrid: document.getElementById('sessionProfileGrid'),
  profileRoleBadge: document.getElementById('profileRoleBadge'),
  sessionDetailsList: document.getElementById('sessionDetailsList'),
  profileUpdateForm: document.getElementById('profileUpdateForm'),
  profileName: document.getElementById('profileName'),
  profileBio: document.getElementById('profileBio'),
  changePasswordForm: document.getElementById('changePasswordForm'),
  curPassword: document.getElementById('curPassword'),
  newPassword: document.getElementById('newPassword'),

  createNoteForm: document.getElementById('createNoteForm'),
  createNoteSubmitBtn: document.getElementById('createNoteSubmitBtn'),
  noteFeedback: document.getElementById('noteFeedback'),
  noteTitle: document.getElementById('noteTitle'),
  noteTag: document.getElementById('noteTag'),
  noteContent: document.getElementById('noteContent'),
  notesScopeSelect: document.getElementById('notesScopeSelect'),
  notesStatusSelect: document.getElementById('notesStatusSelect'),
  refreshNotesBtn: document.getElementById('refreshNotesBtn'),
  notesEmptyState: document.getElementById('notesEmptyState'),
  notesList: document.getElementById('notesList'),

  refreshUsersBtn: document.getElementById('refreshUsersBtn'),
  usersEmptyState: document.getElementById('usersEmptyState'),
  usersList: document.getElementById('usersList'),

  clearLogsBtn: document.getElementById('clearLogsBtn'),
  inspectorMethod: document.getElementById('inspectorMethod'),
  inspectorPath: document.getElementById('inspectorPath'),
  inspectorStatus: document.getElementById('inspectorStatus'),
  inspectorDuration: document.getElementById('inspectorDuration'),
  inspectorEtag: document.getElementById('inspectorEtag'),
  inspectorBody: document.getElementById('inspectorBody'),
  historyList: document.getElementById('historyList'),
};

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function makeEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function renderInspectorEntry(entry) {
  el.inspectorMethod.textContent = entry.method;
  el.inspectorPath.textContent = entry.path;
  el.inspectorStatus.textContent = String(entry.status);
  el.inspectorStatus.className = `status-pill ${entry.ok ? 'status-ok' : 'status-err'}`;
  el.inspectorDuration.textContent = `${entry.durationMs} ms`;
  el.inspectorEtag.textContent = entry.etag || '—';
  el.inspectorBody.textContent = JSON.stringify(entry.payload, null, 2);
}

function renderHistory() {
  clearNode(el.historyList);
  for (const entry of state.history) {
    const row = makeEl('button', 'history-row');
    row.type = 'button';
    row.appendChild(makeEl('span', 'method-pill', entry.method));
    row.appendChild(makeEl('span', 'path', entry.path));
    const code = makeEl('span', 'code', entry.status);
    code.style.color = entry.ok ? '#6ee7b7' : '#fda4af';
    row.appendChild(code);
    row.addEventListener('click', () => renderInspectorEntry(entry));
    el.historyList.appendChild(row);
  }
}

async function apiRequest(method, path, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body;

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  if (state.authMode === 'bearer' && state.inMemoryBearerToken && !options.skipAuth) {
    headers['Authorization'] = `Bearer ${state.inMemoryBearerToken}`;
  }

  const startedAt = performance.now();
  const res = await fetch(path, {
    method,
    headers,
    body,
    credentials: state.authMode === 'cookie' && !options.skipAuth ? 'same-origin' : 'omit',
  });
  const durationMs = Math.round(performance.now() - startedAt);
  const etag = res.headers.get('etag');

  let payload;
  try {
    payload = await res.json();
  } catch {
    payload = { rawStatus: res.status };
  }

  const entry = {
    method,
    path,
    status: res.status,
    ok: res.ok,
    durationMs,
    etag,
    payload,
  };

  renderInspectorEntry(entry);
  state.history.unshift(entry);
  if (state.history.length > 20) {
    state.history.length = 20;
  }
  renderHistory();

  return entry;
}

function updateSessionUI() {
  el.authModeToggleBtn.textContent = state.authMode === 'cookie' ? 'Auth: Cookie' : 'Auth: Bearer';

  if (!state.user) {
    el.sessionUserText.textContent = 'Not signed in';
    el.logoutBtn.classList.add('hidden');
    el.logoutAllBtn.classList.add('hidden');
    el.sessionProfileGrid.classList.add('hidden');
    return;
  }

  el.sessionUserText.textContent = `${state.user.name} (${state.user.role})`;
  el.logoutBtn.classList.remove('hidden');
  el.logoutAllBtn.classList.remove('hidden');
  el.sessionProfileGrid.classList.remove('hidden');

  el.profileRoleBadge.textContent = state.user.role;
  el.profileRoleBadge.className = `badge ${state.user.role === 'admin' ? 'badge-admin' : 'badge-active'}`;

  el.profileName.value = state.user.name || '';
  el.profileBio.value = state.user.bio || '';

  clearNode(el.sessionDetailsList);
  const pairs = [
    ['User ID (_id)', state.user.id],
    ['Email', state.user.email],
    ['Role', state.user.role],
    ['Status', state.user.status],
    ['Active Sessions', String(state.user.activeSessionCount ?? 0)],
    ['Revision (ETag)', state.user.revision],
    ['GitDB Path', state.user.path],
    ['Last Login', state.user.lastLoginAt || '—'],
  ];
  for (const [k, v] of pairs) {
    el.sessionDetailsList.appendChild(makeEl('dt', '', k));
    el.sessionDetailsList.appendChild(makeEl('dd', 'mono', v));
  }
}

function renderNotes() {
  clearNode(el.notesList);
  if (!state.notes.length) {
    el.notesEmptyState.classList.remove('hidden');
    el.notesEmptyState.textContent = state.user
      ? 'No notes match the current filter. Create one above to commit to GitDB!'
      : 'Sign in first, then create or refresh notes.';
    return;
  }

  el.notesEmptyState.classList.add('hidden');

  for (const note of state.notes) {
    const card = makeEl('div', 'item-card');

    const top = makeEl('div', 'item-top');
    const titleWrap = makeEl('div', 'btn-row');
    titleWrap.appendChild(makeEl('span', 'item-title', note.title));
    titleWrap.appendChild(makeEl('span', 'badge', note.tag));
    titleWrap.appendChild(
      makeEl(
        'span',
        `badge ${note.status === 'active' ? 'badge-active' : 'badge-warn'}`,
        note.status
      )
    );
    top.appendChild(titleWrap);

    const actions = makeEl('div', 'btn-row');

    const editBtn = makeEl('button', 'btn btn-secondary btn-xs', 'Edit');
    editBtn.type = 'button';

    const toggleStatusBtn = makeEl(
      'button',
      'btn btn-ghost btn-xs',
      note.status === 'active' ? 'Archive' : 'Reopen'
    );
    toggleStatusBtn.type = 'button';
    toggleStatusBtn.addEventListener('click', () => {
      void updateNoteRequest(note, {
        status: note.status === 'active' ? 'archived' : 'active',
      });
    });

    const staleBtn = makeEl('button', 'btn btn-warn-ghost btn-xs', 'Test Stale 412');
    staleBtn.type = 'button';
    staleBtn.title =
      'Intentionally sends a stale If-Match SHA to demonstrate GitDB concurrency control';
    staleBtn.addEventListener('click', () => {
      void apiRequest('PATCH', `/api/v1/notes/${encodeURIComponent(note.id)}`, {
        headers: { 'If-Match': '"0000000000000000000000000000000000000000"' },
        body: { title: `${note.title} (stale test)` },
      });
    });

    const deleteBtn = makeEl('button', 'btn btn-danger-ghost btn-xs', 'Delete');
    deleteBtn.type = 'button';
    deleteBtn.addEventListener('click', () => {
      void deleteNoteRequest(note);
    });

    actions.appendChild(editBtn);
    actions.appendChild(toggleStatusBtn);
    actions.appendChild(staleBtn);
    actions.appendChild(deleteBtn);
    top.appendChild(actions);

    const content = makeEl('p', 'item-content', note.content);

    const meta = makeEl('div', 'item-meta');
    meta.appendChild(makeEl('span', 'mono', `id: ${note.id}`));
    meta.appendChild(makeEl('span', 'mono', `rev: ${note.revision.slice(0, 12)}...`));
    meta.appendChild(makeEl('span', '', `owner: ${note.ownerEmail}`));
    meta.appendChild(makeEl('span', 'mono', note.path));

    const editForm = makeEl('form', 'stack-form hidden');
    const titleInput = makeEl('input');
    titleInput.type = 'text';
    titleInput.value = note.title;
    titleInput.required = true;
    const contentInput = makeEl('textarea');
    contentInput.rows = 2;
    contentInput.value = note.content;
    contentInput.required = true;
    const saveEditBtn = makeEl('button', 'btn btn-primary btn-xs', 'Save Changes (If-Match)');
    saveEditBtn.type = 'submit';
    editForm.appendChild(titleInput);
    editForm.appendChild(contentInput);
    editForm.appendChild(saveEditBtn);

    editBtn.addEventListener('click', () => {
      editForm.classList.toggle('hidden');
    });

    editForm.addEventListener('submit', (e) => {
      e.preventDefault();
      void updateNoteRequest(note, {
        title: titleInput.value,
        content: contentInput.value,
      });
    });

    card.appendChild(top);
    card.appendChild(content);
    card.appendChild(meta);
    card.appendChild(editForm);
    el.notesList.appendChild(card);
  }
}

function renderUsers() {
  clearNode(el.usersList);
  if (!state.users.length) {
    el.usersEmptyState.classList.remove('hidden');
    return;
  }
  el.usersEmptyState.classList.add('hidden');

  for (const usr of state.users) {
    const card = makeEl('div', 'item-card');
    const top = makeEl('div', 'item-top');

    const titleWrap = makeEl('div', 'btn-row');
    titleWrap.appendChild(makeEl('span', 'item-title', `${usr.name} (${usr.email})`));
    titleWrap.appendChild(
      makeEl('span', `badge ${usr.role === 'admin' ? 'badge-admin' : ''}`, usr.role)
    );
    titleWrap.appendChild(
      makeEl(
        'span',
        `badge ${usr.status === 'active' ? 'badge-active' : 'badge-danger'}`,
        usr.status
      )
    );
    top.appendChild(titleWrap);

    const actions = makeEl('div', 'btn-row');
    const roleBtn = makeEl(
      'button',
      'btn btn-secondary btn-xs',
      usr.role === 'admin' ? 'Demote to Member' : 'Promote to Admin'
    );
    roleBtn.type = 'button';
    roleBtn.addEventListener('click', () => {
      void updateUserRole(usr, usr.role === 'admin' ? 'member' : 'admin');
    });

    const statusBtn = makeEl(
      'button',
      'btn btn-warn-ghost btn-xs',
      usr.status === 'active' ? 'Suspend' : 'Activate'
    );
    statusBtn.type = 'button';
    statusBtn.addEventListener('click', () => {
      void updateUserStatus(usr, usr.status === 'active' ? 'suspended' : 'active');
    });

    const delBtn = makeEl('button', 'btn btn-danger-ghost btn-xs', 'Delete User');
    delBtn.type = 'button';
    delBtn.addEventListener('click', () => {
      void deleteUser(usr);
    });

    actions.appendChild(roleBtn);
    actions.appendChild(statusBtn);
    actions.appendChild(delBtn);
    top.appendChild(actions);

    const meta = makeEl('div', 'item-meta');
    meta.appendChild(makeEl('span', 'mono', `id: ${usr.id}`));
    meta.appendChild(makeEl('span', 'mono', `rev: ${usr.revision.slice(0, 12)}...`));
    meta.appendChild(makeEl('span', '', `sessions: ${usr.activeSessionCount}`));
    meta.appendChild(makeEl('span', 'mono', usr.path));

    card.appendChild(top);
    card.appendChild(meta);
    el.usersList.appendChild(card);
  }
}

async function refreshHealth() {
  const entry = await apiRequest('GET', '/api/v1/health', { skipAuth: true });
  const gitdb = entry.payload?.data?.gitdb;
  if (!gitdb) {
    el.dbStatusPill.className = 'pill pill-error';
    el.dbStatusText.textContent = 'Health probe failed';
    return;
  }

  if (gitdb.status === 'ready') {
    el.dbStatusPill.className = 'pill pill-ready';
    el.dbStatusText.textContent = `GitDB Ready · ${gitdb.repository} (${gitdb.branch})`;
    el.setupBanner.classList.add('hidden');
    return;
  }

  el.dbStatusPill.className =
    gitdb.status === 'awaiting-setup' ? 'pill pill-warn' : 'pill pill-error';
  el.dbStatusText.textContent = `GitDB: ${gitdb.status}`;
  el.setupBanner.className = `banner ${gitdb.status === 'awaiting-setup' ? 'banner-warn' : 'banner-error'}`;
  el.setupBannerTitle.textContent = `GitDB Status: ${gitdb.status}`;
  el.setupBannerBody.textContent = gitdb.message;
}

async function refreshCurrentSession() {
  const entry = await apiRequest('GET', '/api/v1/auth/me');
  if (entry.ok && entry.payload?.data?.user) {
    state.user = entry.payload.data.user;
    state.sessionId = entry.payload.data.sessionId ?? null;
  } else {
    state.user = null;
    state.sessionId = null;
  }
  updateSessionUI();
}

async function loadNotes() {
  const params = new URLSearchParams();
  params.set('scope', el.notesScopeSelect.value || 'mine');
  if (el.notesStatusSelect.value) {
    params.set('status', el.notesStatusSelect.value);
  }
  const entry = await apiRequest('GET', `/api/v1/notes?${params.toString()}`);
  if (entry.ok && Array.isArray(entry.payload?.data?.items)) {
    state.notes = entry.payload.data.items;
  } else if (!entry.ok) {
    state.notes = [];
  }
  renderNotes();
}

async function updateNoteRequest(note, patch) {
  const entry = await apiRequest('PATCH', `/api/v1/notes/${encodeURIComponent(note.id)}`, {
    headers: { 'If-Match': `"${note.revision}"` },
    body: patch,
  });
  if (entry.ok) {
    await loadNotes();
  }
}

async function deleteNoteRequest(note) {
  const entry = await apiRequest('DELETE', `/api/v1/notes/${encodeURIComponent(note.id)}`, {
    headers: { 'If-Match': `"${note.revision}"` },
  });
  if (entry.ok) {
    await loadNotes();
  }
}

async function loadUsers() {
  await runWithButtonLock(el.refreshUsersBtn, 'Loading Users...', async () => {
    const entry = await apiRequest('GET', '/api/v1/users');
    if (entry.ok && Array.isArray(entry.payload?.data?.items)) {
      state.users = entry.payload.data.items;
      el.usersEmptyState.textContent = 'No users registered yet.';
    } else if (!entry.ok) {
      state.users = [];
      el.usersEmptyState.textContent = entry.payload?.message || 'Unable to load users.';
    }
    renderUsers();
  });
}

async function updateUserRole(usr, role) {
  const entry = await apiRequest('PATCH', `/api/v1/users/${encodeURIComponent(usr.id)}/role`, {
    headers: { 'If-Match': `"${usr.revision}"` },
    body: { role },
  });
  if (entry.ok) {
    await loadUsers();
  }
}

async function updateUserStatus(usr, status) {
  const entry = await apiRequest('PATCH', `/api/v1/users/${encodeURIComponent(usr.id)}/status`, {
    headers: { 'If-Match': `"${usr.revision}"` },
    body: { status },
  });
  if (entry.ok) {
    await loadUsers();
  }
}

async function deleteUser(usr) {
  const entry = await apiRequest('DELETE', `/api/v1/users/${encodeURIComponent(usr.id)}`, {
    headers: { 'If-Match': `"${usr.revision}"` },
  });
  if (entry.ok) {
    await loadUsers();
  }
}

// Tab switching
for (const btn of document.querySelectorAll('.tab-btn')) {
  btn.addEventListener('click', () => {
    const target = btn.getAttribute('data-tab');
    for (const tabBtn of document.querySelectorAll('.tab-btn')) {
      tabBtn.classList.toggle('active', tabBtn === btn);
    }
    for (const pane of document.querySelectorAll('.tab-pane')) {
      pane.classList.toggle('active', pane.id === `tab-${target}`);
    }
  });
}

el.refreshHealthBtn.addEventListener('click', () => void refreshHealth());
el.checkMeBtn.addEventListener('click', () => void refreshCurrentSession());
el.testUnauthBtn.addEventListener(
  'click',
  () => void apiRequest('GET', '/api/v1/notes', { skipAuth: true })
);

el.authModeToggleBtn.addEventListener('click', () => {
  state.authMode = state.authMode === 'cookie' ? 'bearer' : 'cookie';
  updateSessionUI();
});

el.fillDemoUserBtn.addEventListener('click', () => {
  const stamp = Math.floor(Math.random() * 9000 + 1000);
  el.regName.value = `Tester ${stamp}`;
  el.regEmail.value = `tester.${stamp}@example.com`;
  el.regPassword.value = 'StrongPass123!';
  el.regBio.value = 'Exploring GitDB Express integration';
});

function showFormFeedback(node, entry) {
  if (!node) return;
  if (!entry) {
    node.className = 'form-feedback hidden';
    node.textContent = '';
    return;
  }
  const msg = entry.payload?.message || `HTTP ${entry.status}`;
  node.className = `form-feedback ${entry.ok ? 'form-feedback-ok' : 'form-feedback-err'}`;
  node.textContent = `[${entry.status}] ${msg}`;
}

async function runWithButtonLock(btn, busyText, fn) {
  if (btn && btn.disabled) return;
  const originalText = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = busyText;
  }
  try {
    await fn();
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }
}

el.registerForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void runWithButtonLock(el.registerSubmitBtn, 'Committing to GitDB...', async () => {
    const entry = await apiRequest('POST', '/api/v1/auth/register', {
      body: {
        name: el.regName.value,
        email: el.regEmail.value,
        password: el.regPassword.value,
        bio: el.regBio.value || undefined,
      },
    });
    showFormFeedback(el.registerFeedback, entry);
    if (entry.ok && entry.payload?.data?.user) {
      state.user = entry.payload.data.user;
      state.inMemoryBearerToken = entry.payload.data.accessToken || null;
      el.loginEmail.value = el.regEmail.value;
      el.loginPassword.value = el.regPassword.value;
      updateSessionUI();
      await loadNotes();
    }
  });
});

el.loginForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void runWithButtonLock(el.loginSubmitBtn, 'Signing In...', async () => {
    const entry = await apiRequest('POST', '/api/v1/auth/login', {
      body: {
        email: el.loginEmail.value,
        password: el.loginPassword.value,
      },
    });
    showFormFeedback(el.loginFeedback, entry);
    if (entry.ok && entry.payload?.data?.user) {
      state.user = entry.payload.data.user;
      state.inMemoryBearerToken = entry.payload.data.accessToken || null;
      updateSessionUI();
      await loadNotes();
    }
  });
});

el.logoutBtn.addEventListener('click', () => {
  void (async () => {
    const entry = await apiRequest('POST', '/api/v1/auth/logout');
    if (entry.ok) {
      state.user = null;
      state.inMemoryBearerToken = null;
      state.notes = [];
      state.users = [];
      updateSessionUI();
      renderNotes();
      renderUsers();
    }
  })();
});

el.logoutAllBtn.addEventListener('click', () => {
  void (async () => {
    const entry = await apiRequest('POST', '/api/v1/auth/logout-all');
    if (entry.ok) {
      state.user = null;
      state.inMemoryBearerToken = null;
      state.notes = [];
      state.users = [];
      updateSessionUI();
      renderNotes();
      renderUsers();
    }
  })();
});

el.profileUpdateForm.addEventListener('submit', (e) => {
  e.preventDefault();
  if (!state.user) return;
  void (async () => {
    const entry = await apiRequest('PATCH', '/api/v1/users/me', {
      headers: { 'If-Match': `"${state.user.revision}"` },
      body: {
        name: el.profileName.value,
        bio: el.profileBio.value,
      },
    });
    if (entry.ok && entry.payload?.data?.user) {
      state.user = entry.payload.data.user;
      updateSessionUI();
    }
  })();
});

el.changePasswordForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void (async () => {
    const entry = await apiRequest('POST', '/api/v1/auth/change-password', {
      body: {
        currentPassword: el.curPassword.value,
        newPassword: el.newPassword.value,
      },
    });
    if (entry.ok && entry.payload?.data?.user) {
      state.user = entry.payload.data.user;
      state.inMemoryBearerToken = entry.payload.data.accessToken || null;
      el.curPassword.value = '';
      el.newPassword.value = '';
      updateSessionUI();
    }
  })();
});

el.createNoteForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void runWithButtonLock(el.createNoteSubmitBtn, 'Committing Note...', async () => {
    const entry = await apiRequest('POST', '/api/v1/notes', {
      body: {
        title: el.noteTitle.value,
        tag: el.noteTag.value,
        content: el.noteContent.value,
      },
    });
    showFormFeedback(el.noteFeedback, entry);
    if (entry.ok) {
      el.noteTitle.value = '';
      el.noteContent.value = '';
      await loadNotes();
    }
  });
});

el.refreshNotesBtn.addEventListener('click', () => void loadNotes());
el.notesScopeSelect.addEventListener('change', () => void loadNotes());
el.notesStatusSelect.addEventListener('change', () => void loadNotes());
el.refreshUsersBtn.addEventListener('click', () => void loadUsers());
el.clearLogsBtn.addEventListener('click', () => {
  state.history = [];
  renderHistory();
});

// Initial bootstrap checks on load
void (async () => {
  updateSessionUI();
  await refreshHealth();
  const meEntry = await apiRequest('GET', '/api/v1/auth/me');
  if (meEntry.ok && meEntry.payload?.data?.user) {
    state.user = meEntry.payload.data.user;
    updateSessionUI();
    await loadNotes();
  }
})();
