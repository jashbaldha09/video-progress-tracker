'use strict';

window.AppUtils = (() => {
  const STORAGE_KEY = 'progressTrackerV1';
  const THEME_KEY = 'progressTrackerTheme';
  const SIDEBAR_SESSION_KEY = 'progressTrackerSidebarCollapsed';
  const INTRO_SEEN_KEY = 'progressTrackerIntroSeen';

  const $ = id => document.getElementById(id);
  const toastTimers = new Map();

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char]);
  }

  function youtubeThumb(videoId) {
    if (!videoId) return '';
    return `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/hqdefault.jpg`;
  }

  function parseDuration(value) {
    const raw = String(value || '').trim().toLowerCase();
    if (/^\d+$/.test(raw)) return Number(raw);
    const dotClock = raw.split('.');
    if (dotClock.length === 2 && dotClock.every(part => /^\d+$/.test(part))) {
      const [minutes, seconds] = dotClock.map(Number);
      return seconds < 60 ? minutes * 60 + seconds : null;
    }
    if (dotClock.length === 3 && dotClock.every(part => /^\d+$/.test(part))) {
      const [hours, minutes, seconds] = dotClock.map(Number);
      return seconds < 60 && minutes < 60 ? hours * 3600 + minutes * 60 + seconds : null;
    }
    const clock = raw.split(':');
    if (clock.length === 2 && clock.every(part => /^\d+$/.test(part))) {
      const [minutes, seconds] = clock.map(Number);
      return seconds < 60 ? minutes * 60 + seconds : null;
    }
    if (clock.length === 3 && clock.every(part => /^\d+$/.test(part))) {
      const [hours, minutes, seconds] = clock.map(Number);
      return minutes < 60 && seconds < 60 ? hours * 3600 + minutes * 60 + seconds : null;
    }
    const unit = raw.match(/^(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)$/);
    if (!unit) return null;
    const amount = Number(unit[1]);
    const suffix = unit[2][0];
    return amount * (suffix === 'h' ? 3600 : suffix === 'm' ? 60 : 1);
  }

  function parseStudyTime(value, defaultUnit) {
    const raw = String(value || '').trim().toLowerCase();
    if (!raw) return null;
    const match = raw.match(/^(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)?$/);
    if (!match || Number(match[1]) <= 0) return null;
    const unit = match[2] ? match[2][0] : defaultUnit[0];
    return Number(match[1]) * (unit === 'h' ? 3600 : unit === 'm' ? 60 : 1);
  }

  function getProjectMetrics(project) {
    const tasks = project?.tasks || [];
    const completed = tasks.filter(t => t.done).length;
    const remaining = tasks.length - completed;
    const totalSec = tasks.reduce((sum, t) => sum + t.sec, 0);
    const doneSec = tasks.reduce((sum, t) => sum + (t.done ? t.sec : 0), 0);
    const remainingSec = totalSec - doneSec;
    const percent = totalSec ? Math.round((doneSec / totalSec) * 100) : 0;
    return { tasks, completed, remaining, totalSec, doneSec, remainingSec, percent };
  }

  function formatStudyDuration(seconds) {
    if (seconds > 0 && seconds < 60) return 'under 1 min';
    const minutes = Math.round(seconds / 60);
    const hours = Math.floor(minutes / 60);
    if (!hours) return `${minutes} min`;
    return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
  }

  function formatDuration(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    if (hours) return `${hours}h ${minutes}m ${secs}s`;
    if (minutes) return secs ? `${minutes}m ${secs}s` : `${minutes}m`;
    return `${secs}s`;
  }

  function formatTimestamp(seconds, includeHours = false) {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = n => String(n).padStart(2, '0');
    if (includeHours) return [hours, minutes, secs].map(pad).join(':');
    return hours ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${minutes}:${pad(secs)}`;
  }

  function playlistIdFromUrl(value) {
    try {
      const url = new URL(value);
      return url.searchParams.get('list') || '';
    } catch (error) {
      return '';
    }
  }

  function readLegacyState() {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY));
      return stored && Array.isArray(stored.projects) ? stored : null;
    } catch (error) {
      console.error('Unable to read legacy tracker data.', error);
      return null;
    }
  }

  function loadTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY) || readLegacyState()?.theme;
      return ['light', 'dark'].includes(saved) ? saved : 'light';
    } catch (error) {
      return 'light';
    }
  }

  function saveTheme(theme) {
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch (error) {
      console.error('Unable to save theme preference.', error);
    }
  }

  function showToast(message, type = 'info') {
    const region = $('toastRegion');
    if (!region) return;
    const duplicate = [...region.children].find(t => t.dataset.message === message && t.dataset.type === type);
    if (duplicate) {
      clearTimeout(toastTimers.get(duplicate));
      toastTimers.set(duplicate, setTimeout(() => duplicate.remove(), 4500));
      return;
    }
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.dataset.type = type;
    toast.dataset.message = message;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const mark = document.createElement('span');
    mark.className = 'toast-mark';
    mark.setAttribute('aria-hidden', 'true');

    const text = document.createElement('span');
    text.className = 'toast-message';
    text.textContent = message;

    const close = document.createElement('button');
    close.className = 'toast-close';
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss notification');
    close.textContent = '×';

    const dismiss = () => {
      clearTimeout(toastTimers.get(toast));
      toastTimers.delete(toast);
      toast.remove();
    };
    close.addEventListener('click', dismiss);
    toast.append(mark, text, close);
    region.append(toast);

    if (region.children.length > 4) {
      const oldest = region.firstElementChild;
      clearTimeout(toastTimers.get(oldest));
      toastTimers.delete(oldest);
      oldest.remove();
    }
    toastTimers.set(toast, setTimeout(dismiss, 4500));
  }

  return {
    STORAGE_KEY,
    THEME_KEY,
    SIDEBAR_SESSION_KEY,
    INTRO_SEEN_KEY,
    $,
    escapeHtml,
    youtubeThumb,
    parseDuration,
    parseStudyTime,
    getProjectMetrics,
    formatStudyDuration,
    formatDuration,
    formatTimestamp,
    playlistIdFromUrl,
    readLegacyState,
    loadTheme,
    saveTheme,
    showToast
  };
})();
