'use strict';

(() => {
  const {
    SIDEBAR_SESSION_KEY,
    $,
    escapeHtml,
    youtubeThumb,
    parseDuration,
    parseStudyTime,
    formatDuration,
    playlistIdFromUrl,
    readLegacyState,
    loadTheme,
    saveTheme,
    showToast
  } = window.AppUtils;
  const { svg } = window.AppIcons;
  const { renderCompletionDonut, renderProjectProgressBars } = window.AppCharts;
  const Api = window.AppApi;

  let pendingVideos = null;
  let activeUser = null;
  let workspaceLoad = null;
  let projectsLoaded = false;
  let projectsLoadError = false;
  let projectDialogMode = 'create';
  let migrationResolver = null;
  let authMode = 'signin';
  let authInitialized = false;

  const taskCompletionSaves = new Map();

  const state = {
    projects: [],
    current: null,
    theme: loadTheme(),
    view: 'home',
    searchQuery: '',
    libraryFilter: 'all',
    activeVideoTaskId: null
  };

  const currentProject = () => state.projects.find(p => p.id === state.current) || state.projects[0] || null;

  function setAuthMessage(message, isError = false) {
    const el = $('authMessage');
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('error', isError);
  }

  function authErrorMessage(error) {
    const message = String(error?.message || '').toLowerCase();
    if (message.includes('invalid login credentials') || message.includes('invalid credentials')) {
      return 'Email or password is incorrect.';
    }
    if (message.includes('already registered') || message.includes('already exists') || message.includes('user exists')) {
      return 'An account with this email already exists. Sign in instead.';
    }
    if (message.includes('password') && (message.includes('weak') || message.includes('short') || message.includes('characters'))) {
      return 'Choose a stronger password that meets the project password requirements.';
    }
    if (message.includes('email') && (message.includes('invalid') || message.includes('valid'))) {
      return 'Enter a valid email address.';
    }
    if (message.includes('fetch') || message.includes('network') || message.includes('failed to fetch')) {
      return 'Could not reach Supabase. Check your connection and try again.';
    }
    return error?.message || 'Authentication failed. Try again.';
  }

  function showSession(session) {
    const user = session?.user || null;
    const ready = user && activeUser?.id === user.id && projectsLoaded;
    $('authLoading').hidden = !user || Boolean(ready);
    $('authScreen').hidden = Boolean(user);
    $('app').hidden = !ready;

    const email = user?.email || '';
    $('userEmailLabel').textContent = email;
    $('dropdownUserEmail').textContent = email;
    $('userAvatarInitial').textContent = (email[0] || 'U').toUpperCase();

    if (!user) $('authPassword').value = '';
    updateDocumentTitle();
  }

  function updateDocumentTitle() {
    if ($('app').hidden) {
      document.title = `${authMode === 'signup' ? 'Sign Up' : 'Sign In'} | Video Progress Tracker`;
      return;
    }
    const project = currentProject();
    document.title = project ? `${project.name} | Video Progress Tracker` : 'Video Progress Tracker';
  }

  /* ---------- Sidebar & Navigation ---------- */
  function setSidebarCollapsed(collapsed, remember = true) {
    $('app').classList.toggle('sidebar-collapsed', collapsed);
    const toggle = $('sidebarToggle');
    if (toggle) {
      const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
      toggle.setAttribute('aria-label', label);
      toggle.setAttribute('title', label);
      toggle.setAttribute('aria-expanded', String(!collapsed));
    }
    if (remember) {
      try { sessionStorage.setItem(SIDEBAR_SESSION_KEY, String(collapsed)); } catch (e) {}
    }
  }

  function setMobileDrawer(open) {
    $('app').classList.toggle('mobile-drawer-open', open);
  }

  function setView(viewName) {
    state.view = viewName;
    document.querySelectorAll('.nav-item[data-view], .mobile-nav-btn[data-view]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.view === viewName);
    });
    document.querySelectorAll('.view-panel').forEach(panel => {
      panel.hidden = panel.dataset.viewPanel !== viewName;
    });
    setMobileDrawer(false);
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openVideoInPlayer(taskId) {
    state.activeVideoTaskId = taskId;
    setView('player');
  }

  /* ---------- Migration & Project Dialogs ---------- */
  function promptMigration() {
    return new Promise(resolve => {
      migrationResolver = resolve;
      projectDialogMode = 'migration';
      $('projectDialogTitle').textContent = 'Import existing tracker data?';
      $('projectDialogCopy').textContent = 'Your browser has saved projects and tasks. Import them into this account before continuing? Your local backup will be kept.';
      $('projectNameField').hidden = true;
      $('projectDeleteCopy').hidden = true;
      $('projectNameInput').required = false;
      $('projectDialogSubmit').textContent = 'Import data';
      $('projectDialogSubmit').className = 'btn btn-primary';
      $('projectDialog').showModal();
    });
  }

  function openProjectDialog(mode) {
    projectDialogMode = mode;
    const project = currentProject();
    const isDelete = mode === 'delete';
    const isRename = mode === 'rename';
    const isFirst = mode === 'first-create';

    $('projectDialogTitle').textContent = isFirst
      ? 'Create your first project'
      : isDelete
        ? 'Delete project?'
        : isRename
          ? 'Rename project'
          : 'Create new project';

    $('projectDialogCopy').textContent = isFirst
      ? 'Give your learning project a name to get started.'
      : isDelete
        ? 'This will remove this project and all its tasks from your account.'
        : isRename
          ? 'Choose a clear name for this project.'
          : 'Organize a playlist or course into its own project.';

    $('projectNameField').hidden = isDelete;
    $('projectDeleteCopy').hidden = !isDelete;
    $('projectDeleteCopy').textContent = isDelete && project
      ? `Delete “${project.name}” and all its tasks? This cannot be undone.`
      : '';
    $('projectNameInput').value = isRename && project ? project.name : '';
    $('projectNameInput').required = !isDelete;
    $('projectNameInput').setAttribute('aria-invalid', 'false');
    $('projectNameError').textContent = '';

    $('projectDialogSubmit').textContent = isFirst
      ? 'Create Project'
      : isDelete
        ? 'Delete project'
        : isRename
          ? 'Save name'
          : 'Create project';
    $('projectDialogSubmit').className = isDelete ? 'btn btn-danger' : 'btn btn-primary';
    $('projectDialogClose').hidden = isFirst;
    $('projectDialogCancel').hidden = isFirst;
    $('projectDialog').showModal();

    if (isDelete) $('projectDialogSubmit').focus();
    else $('projectNameInput').focus();
  }

  function closeProjectDialog(force = false) {
    if (projectDialogMode === 'first-create' && !force) return;
    if ($('projectDialog').open) $('projectDialog').close();
    $('projectDialogClose').hidden = false;
    $('projectDialogCancel').hidden = false;
    if (migrationResolver) {
      const resolve = migrationResolver;
      migrationResolver = null;
      resolve(false);
    }
    $('projectDialogForm').reset();
    $('projectNameError').textContent = '';
    $('projectNameInput').setAttribute('aria-invalid', 'false');
  }

  /* ---------- Workspace Data Loading ---------- */
  const workspaceKey = 'trackerWorkspaceV1';

  function readWorkspace(userId) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(workspaceKey));
      if (saved?.userId === userId && Array.isArray(saved.projects) &&
          saved.projects.every(p => p?.id && p.tasksLoaded && Array.isArray(p.tasks))) {
        return saved;
      }
    } catch {}
    return null;
  }

  function saveWorkspace() {
    if (!activeUser || !projectsLoaded || projectsLoadError) return;
    try {
      sessionStorage.setItem(workspaceKey, JSON.stringify({
        userId: activeUser.id, projects: state.projects, current: state.current
      }));
    } catch {
      try { sessionStorage.removeItem(workspaceKey); } catch {}
    }
  }

  window.addEventListener('pagehide', saveWorkspace);

  async function activateUser(user) {
    if (!user || (activeUser && activeUser.id !== user.id)) {
      try { sessionStorage.removeItem(workspaceKey); } catch {}
      workspaceLoad = null;
      state.activeVideoTaskId = null;
      pendingVideos = null;
      if ($('projectDialog').open) closeProjectDialog(true);
    }
    if (!user) {
      activeUser = null;
      state.projects = [];
      state.current = null;
      projectsLoaded = false;
      projectsLoadError = false;
      render();
      return;
    }

    if (activeUser?.id === user.id) {
      if (workspaceLoad?.userId === user.id) return workspaceLoad.promise;
      if (projectsLoaded) return;
    }

    activeUser = user;
    const load = { userId: user.id };
    workspaceLoad = load;
    const saved = readWorkspace(user.id);
    state.projects = saved?.projects || [];
    state.current = saved?.current || state.projects[0]?.id || null;
    projectsLoaded = Boolean(saved);
    projectsLoadError = false;
    if (saved) {
      render();
      showSession({ user });
    }
    const initialProjects = JSON.stringify(state.projects);

    load.promise = (async () => {
      try {
        const marker = `progressTrackerSupabaseMigrated_${user.id}`;
        const hasLegacy = Boolean(readLegacyState()?.projects?.length);
        if (hasLegacy && localStorage.getItem(marker) !== 'true') {
          await promptMigration();
        }
        if (workspaceLoad !== load) return;
        const projects = await Api.loadProjects();
        if (workspaceLoad !== load) return;
        await Promise.all(projects.map(async project => {
          project.tasks = await Api.loadTasks(project.id);
          project.tasksLoaded = true;
        }));
        if (workspaceLoad !== load) return;
        // Keep edits made while the refresh was in flight, and avoid restarting playback.
        if (JSON.stringify(state.projects) !== initialProjects) return;
        projectsLoaded = true;
        if (!saved || JSON.stringify(projects) !== initialProjects) {
          state.projects = projects;
          if (!projects.some(p => p.id === state.current)) state.current = projects[0]?.id || null;
          render();
        }
        showSession({ user });
        saveWorkspace();
        if (!projects.length && !$('projectDialog').open) openProjectDialog('first-create');
      } catch (error) {
        if (workspaceLoad !== load) return;
        console.error('Unable to load tracker data.', error);
        projectsLoaded = true;
        projectsLoadError = !saved;
        if (!saved) render();
        showSession({ user });
        showToast(saved ? 'Could not refresh. Showing saved progress.' : 'Unable to load projects.', 'error');
      }
    })();

    await load.promise;
    if (workspaceLoad === load) workspaceLoad = null;
  }

  /* ---------- Task Completion Optimistic Persistence ---------- */
  function toggleTaskDone(taskId, checked) {
    const project = currentProject();
    const task = project?.tasks.find(item => item.id === taskId);
    if (!task || task.done === checked) return;

    let save = taskCompletionSaves.get(task.id);
    if (!save) {
      save = { confirmedDone: task.done, revision: 0, persistedRevision: 0, saving: false };
      taskCompletionSaves.set(task.id, save);
    }
    save.revision++;
    task.done = checked;
    render();
    void persistTaskCompletion(project, task, save);
  }

  async function persistTaskCompletion(project, task, save) {
    if (save.saving) return;
    save.saving = true;
    try {
      while (save.persistedRevision < save.revision) {
        const revision = save.revision;
        const done = task.done;
        try {
          const updated = await Api.updateTask(task.id, { done });
          save.confirmedDone = updated.done;
          save.persistedRevision = revision;
        } catch (error) {
          save.persistedRevision = revision;
          if (save.revision === revision) {
            task.done = save.confirmedDone;
            render();
            showToast("Couldn't save the change. Please try again.", 'error');
          }
        }
      }
    } finally {
      save.saving = false;
      if (save.persistedRevision < save.revision) {
        void persistTaskCompletion(project, task, save);
      } else if (taskCompletionSaves.get(task.id) === save) {
        taskCompletionSaves.delete(task.id);
      }
    }
  }

  /* ---------- Rendering Helpers ---------- */
  function getProjectMetrics(project) {
    const tasks = project?.tasks || [];
    const completed = tasks.filter(t => t.done).length;
    const remaining = tasks.length - completed;
    const totalSec = tasks.reduce((sum, t) => sum + t.sec, 0);
    const doneSec = tasks.filter(t => t.done).reduce((sum, t) => sum + t.sec, 0);
    const remainingSec = tasks.filter(t => !t.done).reduce((sum, t) => sum + t.sec, 0);
    const percent = totalSec ? Math.round((doneSec / totalSec) * 100) : 0;
    return { tasks, completed, remaining, totalSec, doneSec, remainingSec, percent };
  }

  function renderStats(metrics) {
    const cards = [
      { label: 'Total Videos / Tasks', value: metrics.tasks.length, icon: 'listVideo' },
      { label: 'Completed', value: metrics.completed, icon: 'checkCircle' },
      { label: 'Remaining', value: metrics.remaining, icon: 'clock' },
      { label: 'Total Duration', value: formatDuration(metrics.totalSec), icon: 'video' },
      { label: 'Still to Watch', value: formatDuration(metrics.remainingSec), icon: 'playCircle' }
    ];
    $('statsGrid').innerHTML = cards.map(card => `
      <div class="stat-card">
        <div class="stat-top">
          <span class="stat-label">${card.label}</span>
          <span class="stat-icon">${svg(card.icon)}</span>
        </div>
        <div class="stat-value">${card.value}</div>
        <div class="stat-accent-bar"></div>
      </div>
    `).join('');
  }

  function renderContinueLearning(project) {
    const container = $('continueLearningGrid');
    if (!project || !project.tasks.length) {
      container.innerHTML = '<div class="empty-state">Import a YouTube playlist or add video tasks to see your Continue Learning queue.</div>';
      return;
    }
    const queue = project.tasks.filter(t => !t.done).slice(0, 4);
    const list = queue.length ? queue : project.tasks.slice(0, 4);
    container.innerHTML = list.map(task => renderVideoCardHtml(task, project)).join('');
  }

  function renderVideoCardHtml(task, project) {
    const thumb = youtubeThumb(task.videoId);
    const pct = task.done ? 100 : 0;
    return `
      <article class="video-card" data-task-id="${escapeHtml(task.id)}">
        <div class="video-thumb-wrap">
          ${thumb
            ? `<img class="video-thumb" src="${thumb}" alt="${escapeHtml(task.name)}" loading="lazy">`
            : `<div class="video-thumb-fallback">${svg('video')}</div>`
          }
          ${task.videoId ? `
            <div class="video-play-overlay">
              <button class="video-play-circle" type="button" data-play-task="${escapeHtml(task.id)}" aria-label="Play ${escapeHtml(task.name)}">
                ${svg('play')}
              </button>
            </div>
          ` : ''}
          <span class="video-status-pill badge ${task.done ? 'badge-success' : 'badge-red'}">${task.done ? 'Completed' : 'Up Next'}</span>
          <span class="video-duration-pill">${formatDuration(task.sec)}</span>
        </div>
        <div class="video-card-body">
          <h3 class="video-card-title">${escapeHtml(task.name)}</h3>
          <div class="video-card-meta">
            <span>${escapeHtml(project.name)}</span>
            <span>${task.source === 'youtube' ? 'YouTube' : 'Manual'}</span>
          </div>
          <div class="video-card-progress"><span style="width:${pct}%"></span></div>
          <div class="video-card-actions">
            ${task.videoId
              ? `<button class="btn btn-primary btn-sm" type="button" data-play-task="${escapeHtml(task.id)}">${svg('play')} Watch</button>`
              : ''
            }
            <button class="btn btn-secondary btn-sm" type="button" data-toggle-task="${escapeHtml(task.id)}">
              ${task.done ? 'Mark Pending' : 'Mark Done'}
            </button>
          </div>
        </div>
      </article>
    `;
  }

  function renderTaskList(project) {
    const listEl = $('taskList');
    if (!project) {
      listEl.innerHTML = '<div class="empty-state">Select or create a project to manage tasks.</div>';
      $('taskCount').textContent = '';
      return;
    }
    const query = state.searchQuery.trim().toLowerCase();
    const filtered = project.tasks.filter(t => !query || t.name.toLowerCase().includes(query));
    $('taskCount').textContent = `${filtered.length} ${filtered.length === 1 ? 'item' : 'items'}`;

    if (!project.tasksLoaded) {
      listEl.innerHTML = '<div class="skeleton" style="height:56px"></div><div class="skeleton" style="height:56px"></div>';
      return;
    }
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-state">${query ? 'No tasks match your search.' : 'No tasks yet. Add one above or import a YouTube playlist.'}</div>`;
      return;
    }

    listEl.innerHTML = filtered.map(task => {
      const thumb = youtubeThumb(task.videoId);
      return `
        <div class="task-row ${task.done ? 'done' : ''} ${thumb ? '' : 'no-thumb'}" data-task-id="${escapeHtml(task.id)}">
          <input class="task-checkbox" type="checkbox" aria-label="Mark ${escapeHtml(task.name)} complete" ${task.done ? 'checked' : ''}>
          ${thumb ? `<img class="task-mini-thumb" src="${thumb}" alt="" loading="lazy" data-play-task="${escapeHtml(task.id)}">` : ''}
          <div class="task-main">
            <span class="task-title">${escapeHtml(task.name)}</span>
            <div class="task-sub">
              <span>${formatDuration(task.sec)}</span>
              ${task.source === 'youtube' ? '<span class="badge badge-red">YouTube</span>' : '<span class="badge badge-neutral">Task</span>'}
            </div>
          </div>
          <div class="task-actions">
            ${task.videoId ? `<button class="icon-btn" type="button" data-play-task="${escapeHtml(task.id)}" title="Play in tracker">${svg('play')}</button>` : ''}
            ${task.videoId ? `<a class="icon-btn" href="https://www.youtube.com/watch?v=${encodeURIComponent(task.videoId)}" target="_blank" rel="noopener noreferrer" title="Open on YouTube">${svg('externalLink')}</a>` : ''}
            <button class="icon-btn" type="button" data-remove-task="${escapeHtml(task.id)}" title="Remove task">${svg('trash')}</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderProjectsView() {
    const grid = $('projectsGrid');
    if (!state.projects.length) {
      grid.innerHTML = '<div class="empty-state">No projects yet. Click "+ New Project" to create your first learning workspace.</div>';
      return;
    }
    grid.innerHTML = state.projects.map(project => {
      const m = getProjectMetrics(project);
      const isActive = project.id === state.current;
      return `
        <article class="project-card ${isActive ? 'active' : ''}">
          <div class="panel-head" style="margin-bottom:0">
            <h3 class="panel-title">${escapeHtml(project.name)}</h3>
            <span class="badge ${m.percent === 100 ? 'badge-success' : 'badge-red'}">${m.percent}%</span>
          </div>
          <p class="panel-note" style="margin:0">${m.completed} of ${m.tasks.length} videos completed · ${formatDuration(m.totalSec)} total</p>
          <div class="bar-track"><div class="bar-fill" style="width:${m.percent}%"></div></div>
          <div class="hero-actions">
            <button class="btn ${isActive ? 'btn-primary' : 'btn-secondary'} btn-sm" type="button" data-open-project="${escapeHtml(project.id)}">
              ${isActive ? 'Active Project' : 'Open Project'}
            </button>
            <button class="btn btn-ghost btn-sm" type="button" data-rename-project="${escapeHtml(project.id)}">${svg('edit')} Rename</button>
            <button class="btn btn-danger btn-sm" type="button" data-delete-project="${escapeHtml(project.id)}">${svg('trash')}</button>
          </div>
        </article>
      `;
    }).join('');
  }

  function renderLibraryView(project) {
    const grid = $('libraryGrid');
    if (!project || !project.tasks.length) {
      grid.innerHTML = '<div class="empty-state">Your library is empty for this project. Import a YouTube playlist or add tasks from Home.</div>';
      return;
    }
    const query = state.searchQuery.trim().toLowerCase();
    const filtered = project.tasks.filter(task => {
      if (query && !task.name.toLowerCase().includes(query)) return false;
      if (state.libraryFilter === 'pending') return !task.done;
      if (state.libraryFilter === 'completed') return task.done;
      if (state.libraryFilter === 'youtube') return task.source === 'youtube';
      if (state.libraryFilter === 'manual') return task.source !== 'youtube';
      return true;
    });

    if (!filtered.length) {
      grid.innerHTML = '<div class="empty-state">No videos or tasks match the selected filter.</div>';
      return;
    }
    grid.innerHTML = filtered.map(task => renderVideoCardHtml(task, project)).join('');
  }

  function renderPlayerView(project) {
    const videoTasks = (project?.tasks || []).filter(t => t.videoId);
    let activeTask = videoTasks.find(t => t.id === state.activeVideoTaskId)
      || videoTasks.find(t => !t.done)
      || videoTasks[0]
      || null;

    if (activeTask) state.activeVideoTaskId = activeTask.id;

    const stage = $('playerStage');
    const queue = $('playerQueueList');

    if (!activeTask) {
      stage.innerHTML = `
        <div class="player-empty-stage">
          <div>
            <p style="font-size:16px;font-weight:700;margin:0 0 8px;">No YouTube videos in this project yet</p>
            <p style="font-size:13.5px;margin:0 0 16px;">Import a YouTube playlist from Home to watch videos directly inside Video Progress Tracker.</p>
            <button class="btn btn-primary" type="button" data-go-home>Go to Home</button>
          </div>
        </div>
      `;
      queue.innerHTML = '<div class="empty-state">No playlist queue available.</div>';
      return;
    }

    const idx = videoTasks.findIndex(t => t.id === activeTask.id);
    const prevTask = idx > 0 ? videoTasks[idx - 1] : null;
    const nextTask = idx >= 0 && idx < videoTasks.length - 1 ? videoTasks[idx + 1] : null;

    stage.innerHTML = `
      <div class="player-frame-wrap">
        <iframe
          src="https://www.youtube.com/embed/${encodeURIComponent(activeTask.videoId)}?rel=0&origin=${encodeURIComponent(window.location.origin)}"
          title="${escapeHtml(activeTask.name)}"
          referrerpolicy="strict-origin-when-cross-origin"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowfullscreen
        ></iframe>
      </div>
      <div class="player-info">
        <div class="player-info-head">
          <div>
            <h2 class="player-video-title">${escapeHtml(activeTask.name)}</h2>
            <p class="panel-note" style="margin:6px 0 0;">${escapeHtml(project.name)} · ${formatDuration(activeTask.sec)} · Video ${idx + 1} of ${videoTasks.length}</p>
          </div>
          <span class="badge ${activeTask.done ? 'badge-success' : 'badge-red'}">${activeTask.done ? 'Completed' : 'In Progress'}</span>
        </div>
        <div class="player-controls-bar">
          <div class="player-nav-group">
            <button class="btn btn-secondary btn-sm" type="button" ${prevTask ? `data-play-task="${escapeHtml(prevTask.id)}"` : 'disabled'}>${svg('chevronLeft')} Previous</button>
            <button class="btn btn-secondary btn-sm" type="button" ${nextTask ? `data-play-task="${escapeHtml(nextTask.id)}"` : 'disabled'}>Next ${svg('chevronRight')}</button>
          </div>
          <div class="player-nav-group">
            <button class="btn ${activeTask.done ? 'btn-secondary' : 'btn-primary'} btn-sm" type="button" data-toggle-task="${escapeHtml(activeTask.id)}">
              ${svg('check')} ${activeTask.done ? 'Completed' : 'Mark Complete'}
            </button>
            <a class="btn btn-ghost btn-sm" href="https://www.youtube.com/watch?v=${encodeURIComponent(activeTask.videoId)}" target="_blank" rel="noopener noreferrer">
              ${svg('externalLink')} YouTube
            </a>
          </div>
        </div>
      </div>
    `;

    queue.innerHTML = videoTasks.map(task => `
      <button class="queue-item ${task.id === activeTask.id ? 'active' : ''}" type="button" data-play-task="${escapeHtml(task.id)}">
        <img class="queue-thumb" src="${youtubeThumb(task.videoId)}" alt="" loading="lazy">
        <div>
          <div class="queue-title">${escapeHtml(task.name)}</div>
          <div class="queue-meta">${formatDuration(task.sec)} · ${task.done ? 'Done' : 'Pending'}</div>
        </div>
      </button>
    `).join('');
  }

  function renderAnalyticsView(project, metrics) {
    $('analyticsDonut').innerHTML = renderCompletionDonut(
      metrics.doneSec,
      metrics.remainingSec,
      metrics.completed,
      metrics.tasks.length
    );
    $('analyticsProjectBars').innerHTML = renderProjectProgressBars(state.projects);
  }

  function renderStudyPlanSummary(project, metrics) {
    if (!project) {
      $('planResult').textContent = 'Select a project to see your study plan.';
      return;
    }
    const dailySeconds = parseStudyTime(project.daily, project.dailyUnit || 'hours');
    const speed = Number(project.speedMultiplier) || 1;
    if (!metrics.remainingSec) {
      $('planResult').textContent = 'All caught up. There is no video time left to plan.';
    } else if (!dailySeconds) {
      $('planResult').textContent = 'Set your daily study time to estimate the time remaining.';
    } else {
      const effectiveDaily = dailySeconds * speed;
      const remainingDays = Math.ceil(metrics.remainingSec / effectiveDaily);
      $('planResult').innerHTML = `<strong>${formatDuration(metrics.remainingSec)}</strong> left to watch.<br>At <strong>${speed}x</strong>, your daily time covers about <strong>${formatDuration(effectiveDaily)}</strong> of video. Estimated time remaining: <strong>${remainingDays} ${remainingDays === 1 ? 'day' : 'days'}</strong>.`;
    }
  }

  function render() {
    document.documentElement.dataset.theme = state.theme;
    const isDark = state.theme === 'dark';
    $('themeToggleBtn').innerHTML = svg(isDark ? 'sun' : 'moon');
    $('themeToggleBtn').title = isDark ? 'Switch to light mode' : 'Switch to dark mode';
    $('themeSettingBtn').textContent = isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';

    const project = currentProject();
    const metrics = getProjectMetrics(project);

    // Sidebar Project List
    $('projectList').innerHTML = state.projects.map(item => {
      const complete = item.tasks.filter(t => t.done).length;
      const active = project && item.id === project.id;
      return `
        <button class="project-item ${active ? 'active' : ''}" type="button" data-project-id="${escapeHtml(item.id)}" aria-current="${active ? 'page' : 'false'}">
          <span class="project-item-left">
            <span class="project-dot"></span>
            <span class="project-name">${escapeHtml(item.name)}</span>
          </span>
          <span class="project-count">${complete}/${item.tasks.length}</span>
        </button>
      `;
    }).join('');

    // Topbar & Hero
    $('topbarProjectTitle').textContent = project
      ? project.name
      : !activeUser ? 'Sign in to continue' : !projectsLoaded ? 'Loading workspace...' : 'No projects yet';

    const firstNext = project?.tasks.find(t => !t.done && t.videoId) || project?.tasks.find(t => t.videoId) || null;
    $('heroGreeting').textContent = project ? `Keep moving on ${project.name}` : 'Welcome to Video Progress Tracker';
    $('heroSubtitle').textContent = project
      ? (metrics.remaining
          ? `You have ${metrics.remaining} video${metrics.remaining === 1 ? '' : 's'} remaining (${formatDuration(metrics.remainingSec)} left). Pick up right where you left off.`
          : 'You have completed every item in this project. Great work!')
      : 'Organize YouTube playlists, track watch progress, and plan your daily study schedule.';

    $('heroProgressPct').textContent = `${metrics.percent}%`;
    $('heroProgressFill').style.width = `${metrics.percent}%`;
    $('heroProgressCompleted').textContent = `${metrics.completed} of ${metrics.tasks.length} completed`;
    $('heroProgressDuration').textContent = `${formatDuration(metrics.doneSec)} watched`;

    const continueBtn = $('heroContinueBtn');
    continueBtn.disabled = !firstNext;
    continueBtn.dataset.playTask = firstNext ? firstNext.id : '';

    // Notification indicator
    $('notifDot').hidden = metrics.remaining === 0;
    $('notifSummaryText').textContent = project
      ? `${metrics.remaining} pending item${metrics.remaining === 1 ? '' : 's'} in ${project.name}`
      : 'No active project selected';

    // Controls enabled state
    const hasProject = Boolean(project);
    $('renameProject').disabled = !hasProject;
    $('deleteProject').disabled = !hasProject;
    $('taskForm').querySelector('button[type="submit"]').disabled = !hasProject;
    $('bulkTaskForm').querySelector('button[type="submit"]').disabled = !hasProject;
    $('dailyTime').disabled = !hasProject;
    $('dailyUnit').disabled = !hasProject;
    $('speedMultiplier').disabled = !hasProject;
    $('importPlaylist').disabled = !pendingVideos || !hasProject;

    if (project) {
      $('dailyTime').value = project.daily || '';
      $('dailyUnit').value = project.dailyUnit || 'hours';
      $('speedMultiplier').value = String(project.speedMultiplier || 1);
    }

    renderStats(metrics);
    renderContinueLearning(project);
    renderTaskList(project);
    renderStudyPlanSummary(project, metrics);
    renderProjectsView();
    renderLibraryView(project);
    if (state.view === 'player') renderPlayerView(project);
    renderAnalyticsView(project, metrics);
    updateDocumentTitle();
  }

  /* ---------- Event Wiring ---------- */
  async function selectProject(projectId) {
    const project = state.projects.find(item => item.id === projectId);
    if (!project) return;
    state.current = projectId;
    if (!project.tasksLoaded) {
      project.tasks = [];
      render();
      try {
        project.tasks = await Api.loadTasks(projectId);
        project.tasksLoaded = true;
      } catch (error) {
        console.error('Unable to load project tasks.', error);
        showToast('Unable to load tasks.', 'error');
      }
    }
    render();
    setMobileDrawer(false);
  }

  // Sidebar & Navigation clicks
  $('sidebarToggle').addEventListener('click', () => {
    setSidebarCollapsed(!$('app').classList.contains('sidebar-collapsed'));
  });
  $('mobileMenuBtn').addEventListener('click', () => setMobileDrawer(true));
  $('sidebarOverlay').addEventListener('click', () => setMobileDrawer(false));

  document.querySelectorAll('.nav-item[data-view], .mobile-nav-btn[data-view]').forEach(btn => {
    btn.addEventListener('click', () => setView(btn.dataset.view));
  });

  $('projectList').addEventListener('click', event => {
    const item = event.target.closest('[data-project-id]');
    if (item) selectProject(item.dataset.projectId);
  });

  $('newProject').addEventListener('click', () => openProjectDialog('create'));
  $('newProjectHeroBtn').addEventListener('click', () => openProjectDialog('create'));
  $('projectsNewBtn').addEventListener('click', () => openProjectDialog('create'));
  $('renameProject').addEventListener('click', () => openProjectDialog('rename'));
  $('deleteProject').addEventListener('click', () => openProjectDialog('delete'));

  $('heroContinueBtn').addEventListener('click', () => {
    const taskId = $('heroContinueBtn').dataset.playTask;
    if (taskId) openVideoInPlayer(taskId);
  });

  // Topbar search & filter chips
  $('globalSearchInput').addEventListener('input', event => {
    state.searchQuery = event.target.value;
    render();
  });

  document.querySelectorAll('.filter-chip[data-filter]').forEach(chip => {
    chip.addEventListener('click', () => {
      state.libraryFilter = chip.dataset.filter;
      document.querySelectorAll('.filter-chip[data-filter]').forEach(c => {
        c.classList.toggle('active', c.dataset.filter === state.libraryFilter);
      });
      render();
    });
  });

  // Delegated actions across cards, task list, player, and projects grid
  document.addEventListener('click', async event => {
    const playBtn = event.target.closest('[data-play-task]');
    if (playBtn && playBtn.dataset.playTask) {
      openVideoInPlayer(playBtn.dataset.playTask);
      return;
    }

    const toggleBtn = event.target.closest('[data-toggle-task]');
    if (toggleBtn) {
      const task = currentProject()?.tasks.find(t => t.id === toggleBtn.dataset.toggleTask);
      if (task) toggleTaskDone(task.id, !task.done);
      return;
    }

    const removeBtn = event.target.closest('[data-remove-task]');
    if (removeBtn) {
      const taskId = removeBtn.dataset.removeTask;
      const taskName = currentProject()?.tasks.find(t => t.id === taskId)?.name;
      removeBtn.disabled = true;
      try {
        await Api.deleteTask(taskId);
        currentProject().tasks = currentProject().tasks.filter(t => t.id !== taskId);
        render();
        showToast(taskName ? `Task deleted: ${taskName}` : 'Task deleted.', 'success');
      } catch (error) {
        console.error('Unable to delete task.', error);
        removeBtn.disabled = false;
        showToast('Unable to delete task.', 'error');
      }
      return;
    }

    const openProjBtn = event.target.closest('[data-open-project]');
    if (openProjBtn) {
      await selectProject(openProjBtn.dataset.openProject);
      setView('home');
      return;
    }

    const renameProjBtn = event.target.closest('[data-rename-project]');
    if (renameProjBtn) {
      await selectProject(renameProjBtn.dataset.renameProject);
      openProjectDialog('rename');
      return;
    }

    const deleteProjBtn = event.target.closest('[data-delete-project]');
    if (deleteProjBtn) {
      await selectProject(deleteProjBtn.dataset.deleteProject);
      openProjectDialog('delete');
      return;
    }

    if (event.target.closest('[data-go-home]')) {
      setView('home');
      return;
    }

    // Close dropdowns when clicking outside
    if (!event.target.closest('.notif-wrapper')) $('notifMenu').hidden = true;
    if (!event.target.closest('.profile-wrapper')) $('profileMenu').hidden = true;
  });

  $('taskList').addEventListener('change', event => {
    const row = event.target.closest('[data-task-id]');
    if (row && event.target.matches('input[type="checkbox"]')) {
      toggleTaskDone(row.dataset.taskId, event.target.checked);
    }
  });

  // Dropdown toggles
  $('notifBtn').addEventListener('click', () => {
    $('profileMenu').hidden = true;
    $('notifMenu').hidden = !$('notifMenu').hidden;
  });
  $('profileBtn').addEventListener('click', () => {
    $('notifMenu').hidden = true;
    $('profileMenu').hidden = !$('profileMenu').hidden;
  });
  $('menuSettingsBtn').addEventListener('click', () => {
    $('profileMenu').hidden = true;
    setView('settings');
  });
  $('menuReplayIntroBtn').addEventListener('click', () => {
    $('profileMenu').hidden = true;
    window.CinematicIntro.play({ force: true });
  });
  $('settingsReplayIntroBtn').addEventListener('click', () => {
    window.CinematicIntro.play({ force: true });
  });

  // Theme toggle
  const handleThemeToggle = () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    saveTheme(state.theme);
    render();
  };
  $('themeToggleBtn').addEventListener('click', handleThemeToggle);
  $('themeSettingBtn').addEventListener('click', handleThemeToggle);

  // Project Dialog
  $('projectDialogClose').addEventListener('click', () => closeProjectDialog());
  $('projectDialogCancel').addEventListener('click', () => closeProjectDialog());
  $('projectDialog').addEventListener('click', event => {
    if (event.target === $('projectDialog') && projectDialogMode !== 'first-create') closeProjectDialog();
  });
  $('projectDialog').addEventListener('cancel', event => {
    event.preventDefault();
    if (projectDialogMode !== 'first-create') closeProjectDialog();
  });

  $('projectDialogForm').addEventListener('submit', async event => {
    event.preventDefault();
    const submit = $('projectDialogSubmit');
    if (submit.disabled) return;
    submit.disabled = true;
    const previousText = submit.textContent;

    if (projectDialogMode === 'migration') {
      try {
        await Api.migrateLocalStorageData(activeUser);
        const resolve = migrationResolver;
        migrationResolver = null;
        closeProjectDialog();
        resolve?.(true);
        showToast('Existing tracker data imported successfully.', 'success');
      } catch (error) {
        console.error('Unable to migrate legacy tracker data.', error);
        $('projectDialogCopy').textContent = 'Import failed. Your local backup is still available. Check your connection and try again.';
        showToast('Unable to import existing data.', 'error');
      } finally {
        submit.disabled = false;
      }
      return;
    }

    if (projectDialogMode === 'delete') {
      const project = currentProject();
      try {
        await Api.deleteProject(project.id);
        state.projects = state.projects.filter(item => item.id !== project.id);
        state.current = state.projects[0]?.id || null;
        render();
        closeProjectDialog();
        showToast('Project deleted.', 'success');
      } catch (error) {
        console.error('Unable to delete project.', error);
        showToast('Unable to delete project.', 'error');
      } finally {
        submit.disabled = false;
        submit.textContent = previousText;
      }
      return;
    }

    const name = $('projectNameInput').value.trim();
    if (!name) {
      submit.disabled = false;
      $('projectNameError').textContent = 'Enter a project name to continue.';
      $('projectNameInput').setAttribute('aria-invalid', 'true');
      $('projectNameInput').focus();
      return;
    }

    if (projectDialogMode === 'rename') {
      try {
        const project = await Api.updateProject(currentProject().id, { name });
        const current = currentProject();
        Object.assign(current, project, {
          tasks: current.tasks,
          tasksLoaded: current.tasksLoaded,
          speedMultiplier: current.speedMultiplier
        });
        render();
        closeProjectDialog();
        showToast('Project renamed successfully.', 'success');
      } catch (error) {
        console.error('Unable to rename project.', error);
        $('projectNameError').textContent = 'Unable to rename project.';
        showToast('Unable to rename project.', 'error');
      } finally {
        submit.disabled = false;
        submit.textContent = previousText;
      }
      return;
    }

    submit.textContent = 'Creating...';
    try {
      const project = await Api.createProject(name);
      state.projects.push(project);
      state.current = project.id;
      render();
      closeProjectDialog(true);
      showToast(projectDialogMode === 'first-create' ? 'Your project is ready.' : 'Project created successfully.', 'success');
    } catch (error) {
      console.error('Unable to create project.', error);
      $('projectNameError').textContent = 'Unable to create project.';
      showToast('Unable to create project.', 'error');
    } finally {
      submit.disabled = false;
      submit.textContent = previousText;
    }
  });

  // Single & Bulk Task Forms
  $('taskForm').addEventListener('submit', async event => {
    event.preventDefault();
    const name = $('taskName').value.trim();
    const seconds = parseDuration($('taskDuration').value);
    if (!name || !seconds || !Number.isFinite(seconds)) {
      $('taskMessage').textContent = 'Enter a task name and a valid duration.';
      $('taskMessage').classList.add('error');
      showToast('Enter a task name and a valid duration.', 'error');
      return;
    }
    const button = $('taskForm').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const [task] = await Api.createTasks(currentProject().id, [{ name, sec: seconds, done: false }]);
      currentProject().tasks.push(task);
      render();
      $('taskForm').reset();
      $('taskMessage').textContent = '';
      $('taskMessage').classList.remove('error');
      $('taskName').focus();
      showToast('Task added successfully.', 'success');
    } catch (error) {
      console.error('Unable to save task.', error);
      showToast('Unable to save task.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  $('bulkTaskForm').addEventListener('submit', async event => {
    event.preventDefault();
    const lines = $('bulkTaskInput').value
      .split(/\r?\n/)
      .map((text, index) => ({ text: text.trim(), index }))
      .filter(line => line.text);

    if (!lines.length) {
      $('bulkTaskMessage').textContent = 'Enter one or more task lines.';
      $('bulkTaskMessage').classList.add('error');
      showToast('Enter one or more task lines.', 'error');
      return;
    }
    const tasks = [];
    for (const line of lines) {
      const separator = line.text.lastIndexOf('|');
      const name = separator >= 0 ? line.text.slice(0, separator).trim() : '';
      const seconds = separator >= 0 ? parseDuration(line.text.slice(separator + 1).trim()) : null;
      if (!name || !seconds || !Number.isFinite(seconds)) {
        $('bulkTaskMessage').textContent = `Line ${line.index + 1}: use task name | duration.`;
        $('bulkTaskMessage').classList.add('error');
        showToast(`Bulk task line ${line.index + 1} is invalid.`, 'error');
        return;
      }
      tasks.push({ name, sec: seconds, done: false });
    }
    const button = $('bulkTaskForm').querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      currentProject().tasks.push(...await Api.createTasks(currentProject().id, tasks));
      render();
      $('bulkTaskInput').value = '';
      $('bulkTaskMessage').textContent = '';
      $('bulkTaskMessage').classList.remove('error');
      showToast(`Added ${tasks.length} tasks.`, 'success');
    } catch (error) {
      console.error('Unable to save bulk tasks.', error);
      showToast('Unable to save tasks.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  // Study Plan persistence
  async function persistDailyTime() {
    const input = $('dailyTime');
    if (!currentProject()) return;
    if (!input.value.trim()) {
      showToast('Enter a valid daily study time.', 'error');
      render();
      return;
    }
    input.disabled = true;
    try {
      const project = await Api.saveDailyStudyTime(currentProject().id, `${input.value} ${$('dailyUnit').value}`);
      const current = currentProject();
      Object.assign(current, project, {
        tasks: current.tasks,
        tasksLoaded: current.tasksLoaded,
        speedMultiplier: current.speedMultiplier
      });
      render();
      showToast('Study plan updated.', 'success');
    } catch (error) {
      console.error('Unable to save daily study time.', error);
      showToast('Unable to save daily study time.', 'error');
    } finally {
      input.disabled = false;
    }
  }
  $('dailyTime').addEventListener('change', persistDailyTime);
  $('dailyUnit').addEventListener('change', persistDailyTime);
  $('speedMultiplier').addEventListener('change', event => {
    if (!currentProject()) return;
    currentProject().speedMultiplier = Number(event.target.value) || 1;
    render();
  });

  // YouTube Playlist Preview & Import
  $('previewPlaylist').addEventListener('click', async () => {
    const playlistId = playlistIdFromUrl($('playlistUrl').value.trim());
    pendingVideos = null;
    $('playlistPreview').classList.add('hidden');
    if (!playlistId) {
      $('playlistMessage').textContent = 'Paste a YouTube playlist URL that includes a playlist ID.';
      $('playlistMessage').classList.add('error');
      showToast('Invalid playlist URL.', 'error');
      return;
    }
    $('previewPlaylist').disabled = true;
    $('playlistMessage').textContent = 'Loading videos...';
    $('playlistMessage').classList.remove('error');
    try {
      const playlist = await Api.fetchPlaylist(playlistId);
      pendingVideos = playlist.videos.map(video => ({ ...video, playlistId }));
      const total = pendingVideos.reduce((sum, v) => sum + v.sec, 0);
      $('playlistTitle').textContent = playlist.title;
      $('playlistMeta').textContent = `${pendingVideos.length} videos · ${formatDuration(total)}${playlist.inaccessible ? ` · ${playlist.inaccessible} unavailable videos skipped` : ''}`;
      $('playlistPreview').classList.remove('hidden');
      $('importPlaylist').disabled = !currentProject();
      $('playlistMessage').textContent = '';
    } catch (error) {
      $('playlistMessage').textContent = error.message || 'Unable to load this playlist.';
      $('playlistMessage').classList.add('error');
      showToast($('playlistMessage').textContent, 'error');
    } finally {
      $('previewPlaylist').disabled = false;
    }
  });

  $('importPlaylist').addEventListener('click', async () => {
    if (!pendingVideos) return;
    const project = currentProject();
    if (!project) {
      $('playlistMessage').textContent = 'Create a project before adding these videos.';
      showToast('Create a project before importing videos.', 'error');
      return;
    }
    const button = $('importPlaylist');
    button.disabled = true;
    try {
      const existingTasks = await Api.loadTasks(project.id);
      const seenVideos = new Set(existingTasks.map(t => t.videoId).filter(Boolean));
      const seenPairs = new Set(existingTasks.filter(t => t.videoId && t.playlistId).map(t => `${t.videoId}:${t.playlistId}`));
      const tasksToInsert = [];
      for (const video of pendingVideos) {
        const pair = `${video.id}:${video.playlistId}`;
        if (seenVideos.has(video.id) || seenPairs.has(pair)) continue;
        tasksToInsert.push({
          name: video.name,
          sec: video.sec,
          done: false,
          source: 'youtube',
          videoId: video.id,
          playlistId: video.playlistId
        });
        seenVideos.add(video.id);
        seenPairs.add(pair);
      }
      const inserted = tasksToInsert.length ? await Api.createTasks(project.id, tasksToInsert) : [];
      project.tasks = await Api.orderTasks([...project.tasks, ...inserted]);
      const added = inserted.length;
      $('playlistMessage').textContent = `Added ${added} video${added === 1 ? '' : 's'}; skipped ${pendingVideos.length - added} duplicate${pendingVideos.length - added === 1 ? '' : 's'}.`;
      pendingVideos = null;
      $('playlistPreview').classList.add('hidden');
      render();
      showToast(`Playlist imported: ${added} video${added === 1 ? '' : 's'}.`, 'success');
    } catch (error) {
      console.error('Unable to import playlist tasks.', error);
      try { project.tasks = await Api.loadTasks(project.id); render(); } catch (e) {}
      const code = error?.code || error?.status;
      $('playlistMessage').textContent = code
        ? `Import failed (error ${code}). Your playlist preview is still available to retry.`
        : 'Import failed. Your playlist preview is still available to retry.';
      showToast('Unable to import playlist tasks.', 'error');
    } finally {
      button.disabled = false;
    }
  });

  $('cancelImport').addEventListener('click', () => {
    pendingVideos = null;
    $('playlistPreview').classList.add('hidden');
    $('playlistMessage').textContent = 'Import cancelled.';
  });

  /* ---------- Authentication Flow ---------- */
  function passwordRules(value) {
    return {
      length: value.length >= 8,
      uppercase: /[A-Z]/.test(value),
      lowercase: /[a-z]/.test(value),
      number: /[0-9]/.test(value),
      special: /[^A-Za-z0-9\s]/.test(value)
    };
  }

  function updatePasswordGuidance() {
    const password = $('authPassword').value;
    const rules = passwordRules(password);
    const passed = Object.values(rules).filter(Boolean).length;
    Object.entries(rules).forEach(([name, valid]) => {
      const item = $('passwordRules').querySelector(`[data-rule="${name}"]`);
      if (!item) return;
      item.dataset.valid = String(valid);
      item.querySelector('.password-rule-icon').textContent = valid ? '✓' : '○';
    });
    const level = !password ? 'empty' : passed === 5 ? 'strong' : passed >= 3 ? 'medium' : 'weak';
    $('passwordStrength').dataset.level = level;
    $('passwordStrengthValue').textContent = level === 'empty' ? 'Not set' : level[0].toUpperCase() + level.slice(1);
    const msg = $('passwordValidationMessage');
    msg.textContent = password && passed < 5 ? 'Meet all five requirements to continue.' : '';
    msg.classList.toggle('error', Boolean(password) && passed < 5);
    updateConfirmPasswordMessage();
    return passed === 5;
  }

  function updateConfirmPasswordMessage() {
    const confirmation = $('authConfirmPassword').value;
    const mismatch = Boolean(confirmation) && confirmation !== $('authPassword').value;
    $('confirmPasswordMessage').textContent = mismatch ? 'Passwords do not match.' : '';
    $('confirmPasswordMessage').classList.toggle('error', mismatch);
    return !mismatch;
  }

  function setPasswordVisibility(input, visible) {
    const toggle = document.querySelector(`.password-toggle[data-target="${input.id}"]`);
    if (!toggle) return;
    input.type = visible ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(visible));
    toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
    toggle.title = visible ? 'Hide password' : 'Show password';
  }

  function hidePasswords() {
    setPasswordVisibility($('authPassword'), false);
    setPasswordVisibility($('authConfirmPassword'), false);
  }

  function setAuthMode(mode) {
    authMode = mode;
    const signingUp = mode === 'signup';
    $('signInTab').setAttribute('aria-selected', String(!signingUp));
    $('signUpTab').setAttribute('aria-selected', String(signingUp));
    $('authSubtitle').textContent = signingUp ? 'Create an account to access your workspace.' : 'Sign in to continue to your workspace.';
    $('authPassword').autocomplete = signingUp ? 'new-password' : 'current-password';
    $('authConfirmPassword').required = signingUp;
    $('confirmPasswordField').hidden = !signingUp;
    $('passwordGuidance').hidden = !signingUp;
    $('authSubmit').textContent = signingUp ? 'Sign Up' : 'Sign In';
    hidePasswords();
    updatePasswordGuidance();
    updateDocumentTitle();
    setAuthMessage('');
  }

  $('signInTab').addEventListener('click', () => setAuthMode('signin'));
  $('signUpTab').addEventListener('click', () => setAuthMode('signup'));
  document.querySelectorAll('.password-toggle').forEach(toggle => {
    toggle.addEventListener('click', () => {
      const input = $(toggle.dataset.target);
      setPasswordVisibility(input, input.type === 'password');
    });
  });
  $('authPassword').addEventListener('input', updatePasswordGuidance);
  $('authConfirmPassword').addEventListener('input', updateConfirmPasswordMessage);

  $('authReplayIntroBtn').addEventListener('click', () => {
    window.CinematicIntro.play({ force: true });
  });

  const handleLogout = async () => {
    const client = Api.getClient();
    if (!client) return;
    $('profileMenu').hidden = true;
    const { error } = await client.auth.signOut();
    if (error) {
      setAuthMessage(authErrorMessage(error), true);
      showToast(authErrorMessage(error), 'error');
    }
  };
  $('logoutMenuBtn').addEventListener('click', handleLogout);
  $('settingsLogoutBtn').addEventListener('click', handleLogout);

  $('authForm').addEventListener('submit', async event => {
    event.preventDefault();
    const email = $('authEmail').value.trim();
    const password = $('authPassword').value;
    const client = Api.getClient();
    if (!client) {
      setAuthMessage('Supabase Auth is not configured. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY on the backend.', true);
      return;
    }

    if (authMode === 'signup') {
      if (!updatePasswordGuidance()) {
        $('passwordValidationMessage').textContent = 'Password does not meet all five requirements.';
        $('passwordValidationMessage').classList.add('error');
        setAuthMessage('Choose a password that meets all listed requirements.', true);
        $('authPassword').focus();
        return;
      }
      if (password !== $('authConfirmPassword').value) {
        updateConfirmPasswordMessage();
        $('confirmPasswordMessage').textContent = 'Passwords do not match.';
        $('confirmPasswordMessage').classList.add('error');
        setAuthMessage('Confirm password must match.', true);
        $('authConfirmPassword').focus();
        return;
      }
    }

    const submit = $('authSubmit');
    submit.disabled = true;
    setAuthMessage(authMode === 'signup' ? 'Creating your account...' : 'Signing in...');
    try {
      if (authMode === 'signup') {
        const { data, error } = await client.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: window.location.origin }
        });
        if (error) throw error;
        if (data.user && !data.session && data.user.identities?.length === 0) {
          setAuthMessage('An account with this email already exists. Sign in instead.', true);
        } else {
          $('authForm').reset();
          hidePasswords();
          updatePasswordGuidance();
          updateConfirmPasswordMessage();
          setAuthMode('signin');
          showSession(data.session || null);
          setAuthMessage(data.session ? '' : 'Sign in to continue.');
          showToast(data.session ? 'Account created successfully.' : 'Account created successfully. Please sign in.', 'success');
        }
      } else {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
        setAuthMessage('');
        showToast('Login successful.', 'success');
      }
    } catch (error) {
      const msg = authErrorMessage(error);
      setAuthMessage(msg, true);
      showToast(msg, 'error');
    } finally {
      submit.disabled = false;
    }
  });

  async function initializeAuth() {
    try {
      if (!window.supabase?.createClient) {
        throw new Error('The Supabase browser client did not load. Check your connection and reload.');
      }
      const response = await fetch('/api/auth/config');
      const config = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(config.error || 'Supabase Auth configuration is unavailable.');

      const client = window.supabase.createClient(config.url, config.publishableKey, {
        auth: { autoRefreshToken: true, detectSessionInUrl: true, persistSession: true }
      });
      Api.setClient(client);

      client.auth.onAuthStateChange((event, session) => {
        if (!authInitialized) return;
        showSession(session);
        void activateUser(session?.user || null);
        if (event === 'SIGNED_OUT') {
          setAuthMessage('Sign in or create an account to continue.');
          showToast('Logout successful.', 'success');
        }
      });

      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      authInitialized = true;

      // Fast-path authenticated returning users; show cinematic intro for unauthenticated first-time visitors
      if (data.session?.user) {
        $('cinematicIntro').hidden = true;
        showSession(data.session);
        await activateUser(data.session.user);
      } else {
        try { sessionStorage.removeItem(workspaceKey); } catch {}
        window.CinematicIntro.play({
          onComplete: () => {
            showSession(null);
          }
        });
      }
      $('authSubmit').disabled = false;
      setAuthMessage(data.session ? '' : 'Sign in or create an account to continue.');
    } catch (error) {
      authInitialized = true;
      $('cinematicIntro').hidden = true;
      showSession(null);
      setAuthMessage(authErrorMessage(error), true);
    }
  }

  // Initial Sidebar State & Boot
  let savedSidebarState = null;
  try { savedSidebarState = sessionStorage.getItem(SIDEBAR_SESSION_KEY); } catch (e) {}
  setSidebarCollapsed(savedSidebarState === 'true', false);
  render();
  initializeAuth();
})();
