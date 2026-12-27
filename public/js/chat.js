'use strict';

window.StudyChat = function (currentProject, getProjects) {
  const { $, parseStudyTime, parseDuration, formatTimestamp, getProjectMetrics, formatStudyDuration } = window.AppUtils;
  const dialog = $('studyChat');
  const input = $('chatQuestion');
  const include = $('includeQueue');
  const log = $('chatMessages');
  const status = $('chatStatus');
  const scroll = $('chatScroll');
  let history = [];
  let pending = null;
  let sessionPlan = null;

  // Calculate a single viewing session locally using the full queue and exact durations.
  function viewingSession(text, project) {
    if (!include.checked || !project) return null;
    const start = text.match(/\b(?:start(?:ing)?|begin(?:ning)?)\s+(?:from|with|at)\s+(.+)/i);
    const clock = text.match(/\b\d{1,3}([.:])\d{1,2}\1\d{1,2}\b/);
    const units = text.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b(?:\s*(?:and\s+)?(\d+)\s*(?:minutes?|mins?|m)\b)?/i);
    const mins = text.match(/\b(\d+)\s*(?:minutes?|mins?|m)\b/i);
    const rate = text.match(/\b(\d+(?:\.\d+)?)\s*[x×](?!\w)/i);
    const followUp = sessionPlan && (start || (rate && /\b(what if|instead|what about|how about)\b/i.test(text)));
    if (/\b(?:days?|weeks?|tomorrow|daily|per day|deadline|din)\b/i.test(text)) return null;
    if (!followUp && !clock && !(/\b(?:today|tonight|session|sequence|which videos?|what can I watch)\b/i.test(text) && (units || mins))) return null;
    if (!followUp && !/\b(?:watch|complete|finish|videos?|playlist|queue|sequence|session|series|lessons?)\b/i.test(text)) return null;

    // A duration following a quoted lesson title describes that lesson, not a new budget.
    const budgetText = start ? text.slice(0, start.index) : text;
    const hasBudget = match => match && match.index < budgetText.length;
    const limit = hasBudget(clock) ? parseDuration(clock[0])
      : hasBudget(units) ? Math.floor(Number(units[1]) * 3600 + Number(units[2] || 0) * 60)
      : hasBudget(mins) ? Number(mins[1]) * 60 : sessionPlan?.limit;
    if (!limit) return 'Enter a positive time limit in hours, minutes and seconds, for example 4:30:00.';
    const speed = rate ? Number(rate[1]) : (followUp && sessionPlan.speed) || Number(project.speedMultiplier) || 1;
    if (!(speed > 0 && speed <= 3)) return 'Choose a playback speed above zero and up to 3×.';
    const videos = project.tasks.filter(t => t.videoId);
    const normalize = value => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    let first = followUp ? sessionPlan.first : 0;
    if (start) {
      const title = normalize(start[1].split(/:\s*\d|\s+for\s+\d/i)[0]);
      const number = title.match(/^(?:video\s*)?(\d+)(?:st|nd|rd|th)?(?: video)?$/);
      if (number) first = Number(number[1]) - 1;
      else {
        const matches = videos.map((v, i) => ({ name: normalize(v.name), i }))
          .filter(v => title && (v.name.includes(title) || title.includes(v.name)));
        const exact = matches.find(v => v.name === title);
        first = exact?.i ?? (matches.length === 1 ? matches[0].i : -1);
      }
      if (first < 0 || first >= videos.length) {
        sessionPlan = { limit, speed, first: 0 };
        return 'I couldn’t identify the starting video. Try “start from video 18” or paste its full title.';
      }
    }
    sessionPlan = { limit, first, speed };
    const capacity = Math.floor(limit * speed);
    let used = 0;
    const lines = [];
    let next;
    for (let i = first; i < videos.length; i++) {
      const video = videos[i];
      if (video.done) continue;
      if (used + video.sec > capacity) {
        next = video;
        break;
      }
      used += video.sec;
      lines.push(`${i + 1}. ${video.name} (${formatTimestamp(video.sec)})`);
    }
    const duration = seconds => formatTimestamp(seconds, true);
    const spare = capacity - used;
    if (!lines.length && !next) return 'There are no pending videos from that point onward.';
    const summary = [`${lines.length} full video${lines.length === 1 ? '' : 's'} at ${speed}× · ${duration(Math.ceil(used / speed))} of ${duration(limit)}`];
    if (lines.length) summary.push(lines.join('\n'));
    if (next && spare > 0) {
      summary.push(`To stay within your limit, stop at ${duration(spare)} in “${next.name}”. Finishing it would put you ${duration(Math.ceil((next.sec - spare) / speed))} over.`);
    } else if (!next && spare > 0) {
      summary.push(`Queue finished with ${duration(Math.floor(spare / speed))} to spare.`);
    }
    return summary.join('\n\n');
  }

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
    sessionPlan = null;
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
    const question = { role: 'user', text };
    const row = message('user', text);
    $('chatWelcome').hidden = true;
    input.value = '';
    input.disabled = $('sendChat').disabled = true;
    status.textContent = 'StudyMate is thinking…';
    scroll.scrollTop = scroll.scrollHeight;
    try {
      const answer = viewingSession(text, currentProject());
      if (answer) {
        message('model', answer);
        history = [...history, question, { role: 'model', text: answer.slice(0, 4000) }].slice(-8);
        status.textContent = '';
        return;
      }
      sessionPlan = null;
      const context = snapshot(currentProject());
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
