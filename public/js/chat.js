'use strict';

window.StudyChat = function (currentProject, getProjects) {
  const { $, parseStudyTime, getProjectMetrics, formatStudyDuration } = window.AppUtils;
  const dialog = $('studyChat');
  const input = $('chatQuestion');
  const include = $('includeQueue');
  const log = $('chatMessages');
  const status = $('chatStatus');
  const scroll = $('chatScroll');
  let history = [];
  let pending = null;

  function snapshot(project) {
    if (!include.checked) return null;
    const projects = getProjects();
    const playlistIds = new Set();
    for (const item of projects) {
      for (const task of item.tasks) {
        if (task.videoId && task.playlistId) playlistIds.add(task.playlistId);
      }
    }
    const counts = {
      projectCount: projects.length,
      playlistsAcrossProjects: playlistIds.size,
      playlistsInCurrentProject: 0
    };
    if (!project) return JSON.stringify(counts);
    const remaining = project.tasks.filter(t => !t.done);
    const videos = project.tasks.filter(t => t.videoId);
    counts.playlistsInCurrentProject = new Set(videos.map(t => t.playlistId).filter(Boolean)).size;
    const metrics = getProjectMetrics(project);
    const pendingVideoSec = remaining.reduce((sum, t) => sum + (t.videoId ? t.sec : 0), 0);
    const minutes = seconds => Number((seconds / 60).toFixed(3));
    const daily = parseStudyTime(project.daily, project.dailyUnit);
    return JSON.stringify({
      ...counts,
      durationProgress: {
        percent: metrics.percent,
        completed: formatStudyDuration(metrics.doneSec),
        total: formatStudyDuration(metrics.totalSec),
        remaining: formatStudyDuration(metrics.remainingSec)
      },
      videoCounts: { completed: videos.filter(t => t.done).length, total: videos.length },
      dailyMinutes: daily ? minutes(daily) : null,
      playbackSpeed: project.speedMultiplier || 1,
      completedCount: project.tasks.length - remaining.length,
      remainingCount: remaining.length,
      remainingVideoMinutes: minutes(pendingVideoSec),
      remainingManualMinutes: minutes(metrics.remainingSec - pendingVideoSec),
      nextItemsInOrder: remaining.slice(0, 100).map(task => ({
        title: task.name.slice(0, 80), minutes: minutes(task.sec), type: task.videoId ? 'video' : 'task'
      }))
    });
  }

  function clear() {
    pending?.abort();
    pending = null;
    history = [];
    log.replaceChildren();
    input.value = status.textContent = '';
    input.disabled = $('sendChat').disabled = false;
    $('chatWelcome').hidden = false;
  }

  function privacy() {
    $('chatPrivacy').textContent = include.checked
      ? 'Gemini receives recent messages, project and playlist counts, current progress, study settings and up to 100 upcoming titles and durations. Switching this off clears the chat.'
      : 'Only recent chat messages are sent to Gemini. Switching this on clears the chat.';
  }

  $('openChat').addEventListener('click', () => {
    privacy();
    dialog.showModal();
    scroll.scrollTop = scroll.scrollHeight;
  });
  $('closeChat').addEventListener('click', () => dialog.close());
  $('clearChat').addEventListener('click', clear);
  include.addEventListener('change', () => { clear(); privacy(); });
  $('chatWelcome').addEventListener('click', event => {
    if (!event.target.matches('button')) return;
    input.value = event.target.textContent;
    input.focus();
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $('chatForm').requestSubmit();
    }
  });

  function message(role, text) {
    const row = document.createElement('div');
    row.className = 'chat-' + role;
    row.textContent = text;
    log.append(row);
    return row;
  }

  $('chatForm').addEventListener('submit', async event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text || pending) return;
    const controller = new AbortController();
    pending = controller;
    const context = snapshot(currentProject());
    const question = { role: 'user', text };
    const row = message('user', text);
    $('chatWelcome').hidden = true;
    input.value = '';
    input.disabled = $('sendChat').disabled = true;
    status.textContent = 'StudyMate is thinking…';
    scroll.scrollTop = scroll.scrollHeight;
    try {
      const { data } = await window.AppApi.getClient().auth.getSession();
      if (!data.session) throw new Error('Sign in again to use chat.');
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + data.session.access_token },
        body: JSON.stringify({
          messages: [...history, question], context,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone
        }),
        signal: controller.signal
      });
      const result = await response.json().catch(() => ({}));
      if (pending !== controller) return;
      if (!response.ok || !result.answer) throw new Error(result.error || 'Chat unavailable. Please retry.');
      message('model', result.answer);
      history = [...history, question, { role: 'model', text: result.answer.slice(0, 4000) }].slice(-8);
      status.textContent = '';
    } catch (error) {
      if (pending !== controller) return;
      row.remove();
      input.value = text;
      status.textContent = error.message || 'Unable to send. Please retry.';
    } finally {
      if (pending === controller) {
        pending = null;
        input.disabled = $('sendChat').disabled = false;
        scroll.scrollTop = scroll.scrollHeight;
        if (dialog.open) input.focus();
      }
    }
  });

  return { reset() { clear(); dialog.close(); } };
};
