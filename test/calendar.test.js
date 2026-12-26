const test = require('node:test');
const assert = require('node:assert/strict');
const studyCalendar = require('../studyCalendar');

const now = new Date('2026-12-26T17:13:00Z');
const queue = JSON.stringify({ remainingVideoMinutes: 561.45, playbackSpeed: 1 });
const plan = text => studyCalendar(text, 'Asia/Kolkata', queue, now);

test('follow-up changes playback speed without losing the deadline', () => {
  const facts = studyCalendar('What if I watch at 2x starting tomorrow?', 'Asia/Kolkata', queue, now,
    'How do I finish by 31/12/26?');
  assert.equal(facts.daysAway, 5);
  assert.equal(facts.videoTargets.timeNeeded, '4 hours 41 minutes');
  assert.equal(facts.videoTargets.dailyStartingTomorrow, '57 minutes');
  assert.equal(plan('Can I finish today?').daysAway, 0);
  assert.equal(plan('Can I finish by tomorrow?').daysAway, 1);
});

test('standalone workload overrides the personal queue', () => {
  const facts = plan('I have 10 hours of videos in 5 days. Give a day by day plan.');
  assert.equal(facts.scenario.daily, '2 hours');
  assert.equal(facts.videoTargets, undefined);
});

test('daily stopping points use queue order and only complete snapshots', () => {
  const data = { remainingVideoMinutes: 561.45, remainingCount: 18,
    nextItemsInOrder: Array.from({ length: 18 }, (_, i) => ({
      title: 'Lesson ' + (i + 1), type: 'video', minutes: i === 17 ? 51.45 : 30
    })) };
  const schedule = () => studyCalendar('Plan my videos over five days', 'Asia/Kolkata', JSON.stringify(data), now);
  assert.deepEqual(schedule().dailyStops.map(s => s.stop + ' ' + s.title), [
    '22 minutes into Lesson 4', '15 minutes into Lesson 8', '7 minutes into Lesson 12',
    '29 minutes into Lesson 15', 'finish Lesson 18'
  ]);
  data.nextItemsInOrder.pop();
  assert.equal(schedule().dailyStops, undefined);
});

test('December 31 is five days away on December 26, with six inclusive study dates', () => {
  for (const date of ['31/12/26', '31/12/2026', '2026-12-31', '31st December 2026', 'Dec 31, 2026']) {
    const facts = plan('I want to finish by ' + date);
    assert.equal(facts.deadline, '2026-12-31');
    assert.equal(facts.daysAway, 5);
    assert.equal(facts.daysIncludingToday, 6);
    assert.equal(facts.minutesLeftToday, 77);
    assert.equal(facts.videoTargets.dailyStartingToday, '1 hour 34 minutes');
    assert.equal(facts.videoTargets.fitsToday, false);
    assert.equal(facts.videoTargets.dailyStartingTomorrow, '1 hour 53 minutes');
  }
});

test('invalid, past and same-day deadlines do not produce impossible future dates', () => {
  assert.equal(plan('31/02/27').invalidDeadline, true);
  assert.equal(plan('25/12/26').daysAway, -1);
  assert.equal(plan('25/12/26').videoTargets, undefined);
  assert.equal(plan('26/12/26').videoTargets.dailyStartingTomorrow, null);
  assert.equal(plan('01/01/27').daysAway, 6);
});

test('local midnight and speed affect video targets while manual time stays unchanged', () => {
  const facts = studyCalendar('31/12/26', 'Asia/Kolkata',
    JSON.stringify({ remainingVideoMinutes: 600, playbackSpeed: 2, remainingManualMinutes: 100 }),
    new Date('2026-12-26T18:30:00Z'));
  assert.equal(facts.today, '2026-12-27');
  assert.equal(facts.daysAway, 4);
  assert.equal(facts.videoTargets.dailyStartingToday, '1 hour');
  assert.equal(facts.allTaskTargets.dailyStartingToday, '1 hour 20 minutes');
});
