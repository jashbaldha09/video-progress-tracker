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
    searchQuery: '',
    queueFilter: 'all',
    activeVideoTaskId: null
  };

  const currentProject = () => state.projects.find(p => p.id === state.current) || state.projects[0] || null;
  const chat = window.StudyChat?.(currentProject);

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

  function showTool(id) {
    document.querySelectorAll('.tool-buttons button[aria-controls]').forEach(button => {
      const target = button.getAttribute('aria-controls');
      $(target).hidden = target !== id;
      button.setAttribute('aria-expanded', String(target === id));
    });
  }

  function resetQueue() {
    chat?.reset();
    state.activeVideoTaskId = null;
    state.searchQuery = $('globalSearchInput').value = '';
    state.queueFilter = 'all';
    showTool(null);
    pendingVideos = null;
    $('playlistUrl').value = '';
    $('playlistPreview').classList.add('hidden');
    $('playlistMessage').textContent = '';
  }

  function openVideoInPlayer(taskId) {
    state.activeVideoTaskId = taskId;
    showTool(null);
    render();
    $('playerStage').scrollIntoView({ block: 'start', behavior: 'instant' });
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
      resetQueue();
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

  function renderTaskList(project) {
    const mixed = project?.tasks.some(t => t.videoId) && project.tasks.some(t => !t.videoId);
    if (!mixed && ['youtube', 'manual'].includes(state.queueFilter)) state.queueFilter = 'all';
    document.querySelectorAll('.filter-chip').forEach(chip => {
      chip.hidden = !mixed && ['youtube', 'manual'].includes(chip.dataset.filter);
      const selected = chip.dataset.filter === state.queueFilter;
      chip.classList.toggle('active', selected);
      chip.setAttribute('aria-pressed', String(selected));
    });
    const listEl = $('taskList');
    if (!project) {
      listEl.innerHTML = '<div class="empty-state">Select or create a project to manage tasks.</div>';
      $('taskCount').textContent = '';
      return;
    }
    const query = state.searchQuery.trim().toLowerCase();
    const filtered = project.tasks.filter(task => {
      if (query && !task.name.toLowerCase().includes(query)) return false;
      if (state.queueFilter === 'pending') return !task.done;
      if (state.queueFilter === 'completed') return task.done;
      if (state.queueFilter === 'youtube') return Boolean(task.videoId);
      if (state.queueFilter === 'manual') return !task.videoId;
      return true;
    });

    $('taskCount').textContent = `${filtered.length} ${filtered.length === 1 ? 'item' : 'items'}`;

    if (!project.tasksLoaded) {
      listEl.innerHTML = '<div class="skeleton" style="height:56px"></div><div class="skeleton" style="height:56px"></div>';
      return;
    }
    if (!filtered.length) {
      listEl.innerHTML = `<div class="empty-state">${project.tasks.length ? 'No items match this search or filter.' : 'Import a YouTube playlist or add a task to get started.'}</div>`;
      return;
    }

    listEl.innerHTML = filtered.map(task => {
      const thumb = youtubeThumb(task.videoId);
      return `
        <div class="task-row ${task.id === state.activeVideoTaskId ? 'playing' : ''} ${task.done ? 'done' : ''} ${thumb ? '' : 'no-thumb'}" data-task-id="${escapeHtml(task.id)}">
          <input class="task-checkbox" type="checkbox" aria-label="Mark ${escapeHtml(task.name)} complete" ${task.done ? 'checked' : ''}>
          ${thumb ? `<img class="task-mini-thumb" src="${thumb}" alt="" loading="lazy" data-play-task="${escapeHtml(task.id)}">` : ''}
          <div class="task-main">
            <span class="task-title">${escapeHtml(task.name)}</span>
            <div class="task-sub">
              <span>${formatDuration(task.sec)}</span>
              ${task.id === state.activeVideoTaskId ? '<span class="badge badge-red">Now playing</span>' : ''}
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

  function renderPlayerView(project) {
    const videoTasks = (project?.tasks || []).filter(t => t.videoId);
    const activeTask = videoTasks.find(t => t.id === state.activeVideoTaskId);
    const frame = $('playerFrame');
    $('playerStage').hidden = !activeTask;
    if (!activeTask) {
      frame.innerHTML = '';
      frame.dataset.video = '';
      $('playerDetails').innerHTML = '';
      state.activeVideoTaskId = null;
      return;
    }

    const idx = videoTasks.findIndex(t => t.id === activeTask.id);
    const prevTask = idx > 0 ? videoTasks[idx - 1] : null;
    const nextTask = idx >= 0 && idx < videoTasks.length - 1 ? videoTasks[idx + 1] : null;

    // Keep the iframe mounted when completion, search or theme changes.
    if (frame.dataset.video !== activeTask.videoId) {
      frame.dataset.video = activeTask.videoId;
      frame.innerHTML = `
        <iframe
          src="https://www.youtube.com/embed/${encodeURIComponent(activeTask.videoId)}?rel=0&origin=${encodeURIComponent(window.location.origin)}"
          title="${escapeHtml(activeTask.name)}"
          referrerpolicy="strict-origin-when-cross-origin"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
          allowfullscreen
        ></iframe>`;
    }
    $('playerDetails').innerHTML = `
      <div class="player-info">
        <div class="player-info-head">
          <div>
            <h2 class="player-video-title">${escapeHtml(activeTask.name)}</h2>
            <p class="panel-note" style="margin:6px 0 0;">${escapeHtml(project.name)} · ${formatDuration(activeTask.sec)} · Video ${idx + 1} of ${videoTasks.length}</p>
          </div>
          <button type="button" class="icon-btn" data-close-player aria-label="Close player" title="Close player">&times;</button>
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

  function applyTheme() {
    document.documentElement.dataset.theme = state.theme;
    const isDark = state.theme === 'dark';
    const button = $('themeToggleBtn');
    button.innerHTML = svg(isDark ? 'sun' : 'moon');
    button.title = isDark ? 'Switch to light mode' : 'Switch to dark mode';
    button.setAttribute('aria-label', button.title);
  }

  function render() {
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

    // Project summary
    $('topbarProjectTitle').textContent = project
      ? project.name
      : !activeUser ? 'Sign in to continue' : !projectsLoaded ? 'Loading workspace...' : 'No projects yet';

    const firstNext = project?.tasks.find(t => !t.done && t.videoId);
    $('heroProgressPct').textContent = `${metrics.percent}%`;
    $('heroProgressFill').style.width = `${metrics.percent}%`;
    $('heroProgressCompleted').textContent = `${metrics.completed} of ${metrics.tasks.length} completed`;
    $('heroProgressDuration').textContent = `${formatDuration(metrics.doneSec)} completed / ${formatDuration(metrics.remainingSec)} remaining`;

    const continueBtn = $('heroContinueBtn');
    continueBtn.disabled = !firstNext;
    continueBtn.dataset.playTask = firstNext ? firstNext.id : '';

    continueBtn.hidden = !firstNext || Boolean(project?.tasks.some(t => t.id === state.activeVideoTaskId));
    continueBtn.textContent = metrics.completed ? 'Continue watching' : 'Start watching';
    $('projectOptions').disabled = !project;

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

    renderTaskList(project);
    renderStudyPlanSummary(project, metrics);
    renderPlayerView(project);
    updateDocumentTitle();
  }

  /* ---------- Event Wiring ---------- */
  async function selectProject(projectId) {
    const project = state.projects.find(item => item.id === projectId);
    if (!project) return;
    if (projectId !== state.current) resetQueue();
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
    window.scrollTo({ top: 0 });
  }

  // Sidebar & Navigation clicks
  $('sidebarToggle').addEventListener('click', () => {
    if ($('app').classList.contains('mobile-drawer-open')) {
      setMobileDrawer(false);
      return;
    }
    setSidebarCollapsed(!$('app').classList.contains('sidebar-collapsed'));
  });
  $('mobileMenuBtn').addEventListener('click', () => setMobileDrawer(true));
  $('sidebarOverlay').addEventListener('click', () => setMobileDrawer(false));

  document.querySelectorAll('.tool-buttons button[aria-controls]').forEach(button => {
    button.addEventListener('click', () => {
      const id = button.getAttribute('aria-controls');
      showTool($(id).hidden ? id : null);
    });
  });

  $('projectList').addEventListener('click', event => {
    const item = event.target.closest('[data-project-id]');
    if (item) selectProject(item.dataset.projectId);
  });

  $('newProject').addEventListener('click', () => openProjectDialog('create'));
  $('renameProject').addEventListener('click', () => openProjectDialog('rename'));
  $('deleteProject').addEventListener('click', () => openProjectDialog('delete'));

  // Queue search & filter chips
  $('globalSearchInput').addEventListener('input', event => {
    state.searchQuery = event.target.value;
    renderTaskList(currentProject());
  });

  document.querySelectorAll('.filter-chip[data-filter]').forEach(chip => {
    chip.addEventListener('click', () => {
      state.queueFilter = chip.dataset.filter;
      renderTaskList(currentProject());
    });
  });

  // Delegated actions for the queue and player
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

    if (event.target.closest('[data-close-player]')) {
      state.activeVideoTaskId = null;
      render();
      window.scrollTo({ top: 0 });
    }
    if (event.target.closest('[data-go-home]')) {
      setMobileDrawer(false);
      window.scrollTo({ top: 0 });
    }
    if (!event.target.closest('#projectOptions')) toggleProjectActions(false);
    if (!event.target.closest('.profile-wrapper')) $('profileMenu').hidden = true;
  });

  $('taskList').addEventListener('change', event => {
    const row = event.target.closest('[data-task-id]');
    if (row && event.target.matches('input[type="checkbox"]')) {
      toggleTaskDone(row.dataset.taskId, event.target.checked);
    }
  });

  // Dropdown toggles
  function toggleProjectActions(open) {
    $('projectActions').hidden = !open;
    $('projectOptions').setAttribute('aria-expanded', String(open));
  }
  $('projectOptions').addEventListener('click', () => toggleProjectActions($('projectActions').hidden));
  $('profileBtn').addEventListener('click', () => {
    $('profileMenu').hidden = !$('profileMenu').hidden;
  });
  $('menuReplayIntroBtn').addEventListener('click', () => {
    $('profileMenu').hidden = true;
    window.CinematicIntro.play({ force: true });
  });
  // Theme toggle
  const handleThemeToggle = () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    saveTheme(state.theme);
    applyTheme();
  };
  $('themeToggleBtn').addEventListener('click', handleThemeToggle);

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
        resetQueue();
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
      resetQueue();
      setMobileDrawer(false);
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
    const projectId = currentProject()?.id;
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
      if (currentProject()?.id !== projectId) return;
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
    const videos = pendingVideos;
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
      for (const video of videos) {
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
      const target = state.projects.find(item => item.id === project.id);
      if (!target) return;
      target.tasks = await Api.orderTasks([...target.tasks, ...inserted]);
      if (pendingVideos !== videos) {
        render();
        return;
      }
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
  applyTheme();
  render();
  initializeAuth();
})();
