'use strict';

window.AppApi = (() => {
  const { parseStudyTime, readLegacyState } = window.AppUtils;

  let authClient = null;

  function setClient(client) {
    authClient = client;
  }

  function getClient() {
    return authClient;
  }

  function projectFromRow(row) {
    return {
      id: row.id,
      name: row.name,
      daily: String(row.daily_study_time),
      dailyUnit: 'minutes',
      speedMultiplier: 1,
      updatedAt: row.updated_at || row.created_at || null,
      tasks: [],
      tasksLoaded: false
    };
  }

  function taskFromRow(row) {
    return {
      id: row.id,
      name: row.name,
      sec: Number(row.duration_seconds) || 0,
      done: Boolean(row.done),
      source: row.source_type || undefined,
      videoId: row.video_id || undefined,
      playlistId: row.playlist_id || undefined,
      updatedAt: row.updated_at || row.created_at || null
    };
  }

  async function requireAuthenticatedUser() {
    if (!authClient) throw new Error('Supabase is not configured.');
    const { data, error } = await authClient.auth.getUser();
    if (error) throw error;
    if (!data.user) throw new Error('Your session has expired. Please sign in again.');
    return data.user;
  }

  function reportDatabaseError(action, error) {
    console.error(`Supabase ${action} failed.`, error);
    throw error;
  }

  // Supabase attaches the session to reads and RLS scopes the results.
  // Avoid an additional auth network request before each query.
  async function loadProjects() {
    const { data, error } = await authClient
      .from('projects')
      .select('id,user_id,name,daily_study_time,created_at,updated_at')
      .order('created_at', { ascending: true });
    if (error) reportDatabaseError('project load', error);
    return (data || []).map(projectFromRow);
  }

  const playlistOrders = new Map();

  async function playlistOrder(playlistId) {
    if (playlistOrders.has(playlistId)) return playlistOrders.get(playlistId);
    try {
      const ids = JSON.parse(localStorage.getItem(`youtubeOrder:${playlistId}`));
      if (Array.isArray(ids) && ids.length) {
        playlistOrders.set(playlistId, ids);
        return ids;
      }
    } catch {}
    // Older imports have no saved order. Keep tasks usable if YouTube is offline.
    try {
      await fetchPlaylist(playlistId);
      return playlistOrders.get(playlistId);
    } catch {
      return [];
    }
  }

  async function orderTasks(tasks) {
    // Only exchange slots belonging to the same playlist, leaving manual tasks in place.
    const groups = new Map();
    tasks.forEach((task, index) => {
      if (!task.playlistId || !task.videoId) return;
      if (!groups.has(task.playlistId)) groups.set(task.playlistId, []);
      groups.get(task.playlistId).push(index);
    });
    const ordered = tasks.slice();
    await Promise.all(Array.from(groups, async ([playlistId, slots]) => {
      const ids = await playlistOrder(playlistId);
      const positions = new Map(ids.map((id, index) => [id, index]));
      const rank = task => positions.get(task.videoId) ?? ids.length;
      const videos = slots.map(index => tasks[index]).sort((a, b) => rank(a) - rank(b));
      slots.forEach((index, i) => { ordered[index] = videos[i]; });
    }));
    return ordered;
  }

  async function loadTasks(projectId) {
    const { data, error } = await authClient
      .from('tasks')
      .select('id,project_id,name,duration_seconds,done,source_type,video_id,playlist_id,created_at,updated_at')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true });
    if (error) reportDatabaseError('task load', error);
    return orderTasks((data || []).map(taskFromRow));
  }

  async function createProject(name) {
    const user = await requireAuthenticatedUser();
    const { data, error } = await authClient
      .from('projects')
      .insert({ user_id: user.id, name, daily_study_time: 60 })
      .select('id,user_id,name,daily_study_time,created_at,updated_at')
      .single();
    if (error) reportDatabaseError('project create', error);
    return { ...projectFromRow(data), tasksLoaded: true };
  }

  async function updateProject(projectId, changes) {
    await requireAuthenticatedUser();
    const values = { ...changes, updated_at: new Date().toISOString() };
    const { data, error } = await authClient
      .from('projects')
      .update(values)
      .eq('id', projectId)
      .select('id,user_id,name,daily_study_time,created_at,updated_at')
      .single();
    if (error) reportDatabaseError('project update', error);
    return projectFromRow(data);
  }

  async function deleteProject(projectId) {
    await requireAuthenticatedUser();
    const { error } = await authClient.from('projects').delete().eq('id', projectId);
    if (error) reportDatabaseError('project delete', error);
  }

  async function createTasks(projectId, tasks) {
    await requireAuthenticatedUser();
    const rows = tasks.map(task => ({
      project_id: projectId,
      name: task.name,
      duration_seconds: task.sec,
      done: Boolean(task.done),
      source_type: task.source || null,
      video_id: task.videoId || null,
      playlist_id: task.playlistId || null
    }));
    const { data, error } = await authClient
      .from('tasks')
      .insert(rows)
      .select('id,project_id,name,duration_seconds,done,source_type,video_id,playlist_id,created_at,updated_at');
    if (error) reportDatabaseError('task create', error);
    return (data || []).map(taskFromRow);
  }

  async function updateTask(taskId, changes) {
    await requireAuthenticatedUser();
    const { data, error } = await authClient
      .from('tasks')
      .update({ ...changes, updated_at: new Date().toISOString() })
      .eq('id', taskId)
      .select('id,project_id,name,duration_seconds,done,source_type,video_id,playlist_id,created_at,updated_at')
      .single();
    if (error) reportDatabaseError('task update', error);
    return taskFromRow(data);
  }

  async function deleteTask(taskId) {
    await requireAuthenticatedUser();
    const { error } = await authClient.from('tasks').delete().eq('id', taskId);
    if (error) reportDatabaseError('task delete', error);
  }

  async function saveDailyStudyTime(projectId, value) {
    const seconds = parseStudyTime(value, 'minutes');
    if (!seconds) throw new Error('Enter a valid daily study time.');
    return updateProject(projectId, { daily_study_time: Math.max(1, Math.round(seconds / 60)) });
  }

  async function migrateLocalStorageData(user) {
    const legacy = readLegacyState();
    if (!legacy?.projects?.length) return false;
    const marker = `progressTrackerSupabaseMigrated_${user.id}`;
    if (localStorage.getItem(marker) === 'true') return false;
    const checkpointKey = `progressTrackerSupabaseMigration_${user.id}`;
    let checkpoint = {};
    try {
      checkpoint = JSON.parse(localStorage.getItem(checkpointKey)) || {};
    } catch (error) {
      checkpoint = {};
    }
    checkpoint.projects ||= {};
    checkpoint.tasks ||= {};

    for (let projectIndex = 0; projectIndex < legacy.projects.length; projectIndex++) {
      const oldProject = legacy.projects[projectIndex];
      let projectId = checkpoint.projects[projectIndex];
      if (!projectId) {
        const result = await createProject(oldProject.name || 'Untitled project');
        projectId = result.id;
        checkpoint.projects[projectIndex] = projectId;
        localStorage.setItem(checkpointKey, JSON.stringify(checkpoint));
      }
      const dailySeconds = parseStudyTime(oldProject.daily, oldProject.dailyUnit || 'hours');
      await updateProject(projectId, {
        daily_study_time: dailySeconds ? Math.max(1, Math.round(dailySeconds / 60)) : 60
      });

      const oldTasks = Array.isArray(oldProject.tasks) ? oldProject.tasks : [];
      checkpoint.tasks[projectIndex] ||= {};
      const pending = oldTasks
        .filter((task, taskIndex) => !checkpoint.tasks[projectIndex][taskIndex])
        .map(task => ({
          name: String(task.name || 'Untitled task'),
          sec: Math.max(0, Number(task.sec) || 0),
          done: Boolean(task.done),
          source: task.source || null,
          videoId: task.videoId || null,
          playlistId: task.playlistId || null
        }));

      if (pending.length) {
        const inserted = await createTasks(projectId, pending);
        let insertedIndex = 0;
        for (let taskIndex = 0; taskIndex < oldTasks.length; taskIndex++) {
          if (checkpoint.tasks[projectIndex][taskIndex]) continue;
          checkpoint.tasks[projectIndex][taskIndex] = inserted[insertedIndex++].id;
        }
        localStorage.setItem(checkpointKey, JSON.stringify(checkpoint));
      }
    }

    localStorage.setItem(marker, 'true');
    localStorage.removeItem(checkpointKey);
    return true;
  }

  async function fetchPlaylist(playlistId) {
    let response;
    try {
      response = await fetch(`/api/youtube/playlist?list=${encodeURIComponent(playlistId)}`);
    } catch (error) {
      throw new Error('Cannot reach the local server. Start the app with npm start and try again.');
    }
    let data = {};
    try {
      data = await response.json();
    } catch (error) {}
    if (!response.ok) throw new Error(data.error || 'Unable to load this playlist.');
    const ids = [...new Set(data.videos.map(video => video.id))];
    playlistOrders.set(playlistId, ids);
    try { localStorage.setItem(`youtubeOrder:${playlistId}`, JSON.stringify(ids)); } catch {}
    return data;
  }

  return {
    setClient,
    getClient,
    loadProjects,
    loadTasks,
    orderTasks,
    createProject,
    updateProject,
    deleteProject,
    createTasks,
    updateTask,
    deleteTask,
    saveDailyStudyTime,
    migrateLocalStorageData,
    fetchPlaylist
  };
})();
