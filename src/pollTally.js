'use strict';

// Votes of a community poll, for its page, its preview picture and the app:
//   { counts: [n per option], total, genders: [{ male, female, other } | null] }
//
// The gender split is only given where it can't point at one voter: the poll
// needs GENDER_MIN_TOTAL votes, and the option GENDER_MIN_OPTION. Everywhere
// else it is null, and the bar is drawn in one colour.

const db = require('./db');

const GENDER_MIN_TOTAL = 20;
const GENDER_MIN_OPTION = 5;

function pollTally(pollId, options) {
  const counts = new Array(options.length).fill(0);
  const split = options.map(() => ({ male: 0, female: 0, other: 0 }));
  db.prepare(
    `SELECT v.option_index AS oi, p.gender AS gender
       FROM poll_votes v LEFT JOIN profiles p ON p.user_id = v.user_id
      WHERE v.poll_id = ?`
  )
    .all(pollId)
    .forEach((r) => {
      const i = r.oi;
      if (!(i >= 0 && i < counts.length)) return;
      counts[i] += 1;
      if (r.gender === 'Male') split[i].male += 1;
      else if (r.gender === 'Female') split[i].female += 1;
      else split[i].other += 1;
    });
  const total = counts.reduce((a, b) => a + b, 0);
  const genders = split.map((g, i) => (total >= GENDER_MIN_TOTAL && counts[i] >= GENDER_MIN_OPTION ? g : null));
  return { counts, total, genders };
}

module.exports = { pollTally };
