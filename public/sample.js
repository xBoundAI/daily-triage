// A made-up morning on a made-up sales team. No person or company here is real.
// Dates are set from the moment you open the page, so it never looks stale.

import { act, arrange, dayAfter } from './day.js';
import { buildBoard } from './lanes.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function sampleTasks(now) {
  const at = (days) => now + days * DAY;
  const said = (from, hoursAgo, text) => ({ from, mine: from === 'You', at: now - hoursAgo * HOUR, text });
  const rows = [
    ['Pricing question from Fernwick Dental', 'reply', 3, 'high', 0, 'Open deals',
      'Six locations. They want one contract, not six.',
      [said('Priya at Fernwick', 19, 'Can we pay quarterly instead of up front? I am taking this to our owner tomorrow.')],
      'Priya takes this to the owner tomorrow and needs your answer first.',
      'Hi Priya, yes, we can do quarterly at [terms]. I will send an updated quote by [time] so you have it for tomorrow. Is there anything else the owner will ask about?'],
    ['Security form for Pebblebrook Freight', 'reply', 2, 'normal', 2, 'Open deals',
      'Their IT team sends this to every new vendor.',
      [said('Tomas at Pebblebrook', 27, 'Did you get the form? Our IT lead can review it this week if it comes back soon.')],
      'Tomas asked about the form, and his IT lead can review it this week.',
      'Hi Tomas, got it, thank you. I will have it back to you by [day]. Who should I copy on your IT team?'],
    ['Message from Owen at Thistlecomb', 'reply', 2, null, null, 'Sample Slack message', '',
      [said('Owen at Thistlecomb', 3, 'Quick one: does the starter plan cover two locations?')],
      'Owen asked whether the starter plan covers two locations.',
      'Hi Owen, the starter plan covers [number]. Do you want me to set up the second one now?'],
    ['Demo for Larkmoor Foods', 'book', 2, 'normal', 3, 'New leads',
      'Came in through the website. Team of twelve.',
      [said('Ada at Larkmoor', 5, 'Any morning in the next few days works for us.')],
      'Ada offered any morning in the next few days, so pick one.',
      'Hi Ada, [day] at [time] works well. I will keep it to thirty minutes. Who else on your team should join?'],
    ['Kickoff call with Tindlewood Hotels', 'book', 1, 'normal', 6, 'Customers',
      'Signed last week. Bring in the onboarding lead.', [],
      'They signed last week and the first call has no time yet.',
      'Hi Ben, welcome aboard. Could we do thirty minutes this week to plan the first month? I am free [time] or [time].'],
    ['Signed quote from Quillstone Labs', 'chase', 3, 'high', -1, 'Open deals',
      'Verbal yes on the call. Waiting on the signature.',
      [said('You', 24 * 8, 'Hi Sam, here is the final quote. Can you sign it this week?')],
      'You sent the quote eight days ago and nobody has answered.',
      'Hi Sam, checking in on the quote. Is anything holding it up on your side? I am happy to talk it through with whoever needs to sign.'],
    ['Intro to the buyer at Marrowby Supply', 'chase', 2, 'normal', 4, 'New leads',
      'Jo offered to make the introduction.',
      [said('You', 24 * 6, 'Hi Jo, are you still happy to introduce me to your buyer?')],
      'You asked Jo six days ago and have not heard back.',
      'Hi Jo, a quick nudge on that intro. I wrote two lines you can forward if it helps. Shall I send them over?'],
    ['Send the renewal quote to Ashgrove Clinics', 'do', 3, 'urgent', 0, 'Customers',
      'Same plan, two more seats.', [],
      'Their contract ends soon and the quote is due today.', ''],
    ['Build the target list for the spring campaign', 'do', 2, 'normal', 3, 'Outbound',
      'Fifty companies. Skip anyone already in a deal.', [],
      'The campaign needs this list in three days.', ''],
    ['Fix the broken link in the welcome email', 'do', 1, 'normal', null, 'Outbound', 'The pricing link goes to a missing page.', [],
      'Small job. New leads hit a dead page until it is fixed.', ''],
    ['Update the price sheet for the old trade show', 'do', 1, 'normal', -16, 'Events', '', [], 'Sixteen days overdue, and nobody is waiting on it.', ''],
    ['Pick a new color for the booth banner', 'wait', 1, 'low', 40, 'Events', '', [], 'Low priority, and not due for over a month.', ''],
    ['Read the article on cold call openers', 'wait', 1, 'low', null, 'Outbound', '', [], 'No date and nobody is waiting on it.', ''],
    ['Clean up old deal stages', 'wait', 1, 'normal', 26, 'Open deals', '', [], 'Not due for almost four weeks.', ''],
    ['Ideas for the customer newsletter', 'wait', 1, 'low', 55, 'Customers', '', [], 'Not due for almost eight weeks.', ''],
  ];
  const verdicts = new Map();
  const tasks = rows.map(([name, lane, importance, priority, due, place, description, comments, why, draft], i) => {
    const id = `sample-${i + 1}`;
    verdicts.set(id, { lane, importance, why, draft, by: 'sample' });
    return { id, name, description, status: 'open', priority, due: due == null ? null : at(due), updated: now, from: '', place, source: place.includes('Slack') ? 'Slack' : 'ClickUp', url: '', comments, commentsRead: true };
  });
  return buildBoard(tasks, verdicts, now);
}

// The sample keeps what you do in this page only. Reload to start over.
export function createSample(now = Date.now()) {
  const board = sampleTasks(now);
  // Made-up time banked on earlier days, so the total has something in it.
  let state = { banked: [3, 2, 1].map((n) => ({ id: `earlier-${n}`, lane: 'reply', minutes: 15 + n * 5, date: dayAfter(now, -n), seen: 0 })), pushed: [] };
  const view = () => {
    const v = arrange(board, state, now);
    return { ...v, banked: { ...v.banked, rate: 0 }, sources: [], at: now };
  };
  return {
    read: view,
    act(request) {
      state = act(board, state, request, now);
      return view();
    },
  };
}
