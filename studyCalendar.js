'use strict';

const dayMs = 86400000;
const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

function duration(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [
    hours && `${hours} hour${hours === 1 ? '' : 's'}`,
    rest && `${rest} minute${rest === 1 ? '' : 's'}`
  ].filter(Boolean).join(' ') || '0 minutes';
}

function deadline(text, year) {
  const iso = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (iso) return iso.slice(1).map(Number);
  const numeric = text.match(/\b(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4}|\d{2})\b/);
  if (numeric) {
    const [, d, m, y] = numeric;
    return [y.length === 2 ? 2000 + Number(y) : Number(y), Number(m), Number(d)];
  }
  const name = text.toLowerCase().match(/\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/);
  if (name) {
    const before = text.slice(0, name.index).match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+$/i);
    const after = text.slice(name.index + name[0].length);
    const parts = before ? after.match(/^,?\s*(\d{4})?/) : after.match(/^\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/i);
    if (parts) return [Number((before ? parts[1] : parts[2]) || year), months.indexOf(name[0].slice(0, 3)) + 1, Number(before?.[1] || parts[1])];
  }
  return null;
}

function timeWindow(text, today) {
  const date = deadline(text, today.slice(0, 4));
  if (date) {
    const [year, month, day] = date;
    const end = new Date(Date.UTC(year, month - 1, day));
    if (end.getUTCFullYear() !== year || end.getUTCMonth() !== month - 1 || end.getUTCDate() !== day) {
      return { invalidDeadline: true };
    }
    return { deadline: end.toISOString().slice(0, 10), daysAway: (end.getTime() - Date.parse(today)) / dayMs };
  }
  const span = text.match(/\b(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)[ -](?:days?|din)\b/i);
  if (span) {
    const days = Number(span[1]) || 'zero one two three four five six seven eight nine ten'.split(' ').indexOf(span[1].toLowerCase());
    if (days > 0) return { studyDays: days };
  }
  const relative = /\b(?:by|until|finish|complete) (?:the end of )?tomorrow\b/i.test(text) ? 1
    : /\b(?:today|tonight)\b/i.test(text) && !/\btomorrow\b/i.test(text) ? 0 : null;
  if (relative === null) return null;
  return { daysAway: relative, deadline: new Date(Date.parse(today) + relative * dayMs).toISOString().slice(0, 10) };
}

// Use cumulative endpoints so a split lesson resumes exactly where it stopped.
function dailyStops(items, days, speed, includeManual) {
  const queue = items.filter(item => includeManual || item.type === 'video');
  const times = queue.map(item => item.minutes / (item.type === 'video' ? speed : 1));
  const total = times.reduce((sum, time) => sum + time, 0);
  if (!total || days > 14 || total < days) return;
  let index = 0, start = 0;
  return Array.from({ length: days }, (_, i) => {
    const end = total * (i + 1) / days;
    while (index < times.length - 1 && start + times[index] < end - 0.0001) {
      start += times[index++];
    }
    const item = queue[index];
    const offset = (end - start) * (item.type === 'video' ? speed : 1);
    const stop = Math.round(offset) >= Math.round(item.minutes) ? 'finish' : duration(Math.round(offset)) + ' into';
    return { day: i + 1, stop, title: item.title };
  });
}

function studyCalendar(text, timeZone, context, now = new Date(), previous = '') {
  let clock;
  try {
    clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    });
  } catch {
    return studyCalendar(text, 'UTC', context, now, previous);
  }
  const local = Object.fromEntries(clock.formatToParts(now).map(p => [p.type, p.value]));
  const facts = {
    today: `${local.year}-${local.month}-${local.day}`,
    localTime: `${local.hour}:${local.minute}`
  };
  const followUp = /\b(what if|what about|instead|same|how about|at \d|aur|agar)\b/i.test(text);
  const window = timeWindow(text, facts.today) || (followUp && timeWindow(previous, facts.today));
  if (window) Object.assign(facts, window);
  if (facts.invalidDeadline) return facts;
  if (facts.daysAway < 0) return facts;
  if (facts.daysAway != null) facts.daysIncludingToday = facts.daysAway + 1;
  facts.minutesLeftToday = 1440 - Number(local.hour) * 60 - Number(local.minute);
  const explicitSpeed = text.match(/\b(\d+(?:\.\d+)?)\s*[x×](?!\w)/i);
  const workload = text.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\s+(?:of\s+)?(?:videos?|content|lectures?|in\b|over\b)/i);
  if (workload && facts.studyDays) {
    facts.scenario = { daily: duration(Math.ceil(Number(workload[1]) * 60 / (Number(explicitSpeed?.[1]) || 1) / facts.studyDays)) };
    return facts;
  }
  let queue;
  try { queue = JSON.parse(context); } catch { return facts; }
  if (!Number.isFinite(queue?.remainingVideoMinutes)) return facts;
  const speed = Number(explicitSpeed?.[1]) || Number(queue.playbackSpeed) || 1;
  facts.speed = speed;
  const videoTime = queue.remainingVideoMinutes / speed;
  function targets(minutes) {
    const daily = days => Math.ceil(minutes / days);
    const summary = { timeNeeded: duration(Math.round(minutes)) };
    if (queue.dailyMinutes > 0) summary.sessionsAtDailyBudget = Math.ceil(minutes / queue.dailyMinutes);
    if (facts.studyDays) return { ...summary, daily: duration(daily(facts.studyDays)) };
    if (!facts.daysIncludingToday) return summary;
    return {
      ...summary,
      dailyStartingToday: duration(daily(facts.daysIncludingToday)),
      fitsToday: daily(facts.daysIncludingToday) <= facts.minutesLeftToday,
      dailyStartingTomorrow: facts.daysAway ? duration(daily(facts.daysAway)) : null
    };
  }
  facts.videoTargets = targets(videoTime);
  if (queue.remainingManualMinutes > 0) facts.allTaskTargets = targets(videoTime + queue.remainingManualMinutes);
  const includeManual = !/\bvideos?\b/i.test(text) && queue.remainingManualMinutes > 0;
  const selected = includeManual ? facts.allTaskTargets : facts.videoTargets;
  const tomorrow = /\b(?:start(?:ing)?|from) tomorrow\b/i.test(text) || selected.fitsToday === false;
  const days = facts.studyDays || (tomorrow ? facts.daysAway : facts.daysIncludingToday);
  if (days && /\b(plan|schedule|breakdown|day.by.day)\b/i.test(text) &&
      Array.isArray(queue.nextItemsInOrder) && queue.nextItemsInOrder.length === queue.remainingCount &&
      queue.nextItemsInOrder.every(item => item?.minutes > 0 && typeof item.title === 'string')) {
    facts.dailyStops = dailyStops(queue.nextItemsInOrder, days, speed, includeManual);
  }
  return facts;
}

module.exports = studyCalendar;
