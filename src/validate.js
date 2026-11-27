export class ValidationError extends Error {}
export class NotFoundError extends Error {}

export const STATUSES = new Set(['scheduled', 'live', 'innings_break', 'completed', 'abandoned']);

const isInt = (v, min = 0) => Number.isInteger(v) && v >= min;
export const isStr = (v) => typeof v === 'string' && v.length > 0;

export function validateSnapshot(s) {
  if (!s || typeof s !== 'object') throw new ValidationError('snapshot must be an object');
  if (!isInt(s.sequence)) throw new ValidationError('snapshot.sequence must be a non-negative integer');
  if (!isInt(s.revision, 1)) throw new ValidationError('snapshot.revision must be an integer >= 1');
  if (!STATUSES.has(s.status)) throw new ValidationError(`snapshot.status must be one of ${[...STATUSES].join(', ')}`);
  if (!isInt(s.innings, 1)) throw new ValidationError('snapshot.innings must be an integer >= 1');
  if (!isInt(s.runs)) throw new ValidationError('snapshot.runs must be a non-negative integer');
  if (!isInt(s.wickets)) throw new ValidationError('snapshot.wickets must be a non-negative integer');
  if (!isStr(s.overs)) throw new ValidationError('snapshot.overs must be a string'); 
  return {
    sequence: s.sequence, revision: s.revision, status: s.status, innings: s.innings,
    runs: s.runs, wickets: s.wickets, overs: s.overs,
  };
}

export function validateCommentary(c) {
  if (!c || typeof c !== 'object') throw new ValidationError('commentary must be an object');
  if (!isStr(c.ballId)) throw new ValidationError('commentary.ballId is required');
  if (!isInt(c.sequence)) throw new ValidationError('commentary.sequence must be a non-negative integer');
  if (!isInt(c.revision, 1)) throw new ValidationError('commentary.revision must be an integer >= 1');
  if (!isInt(c.innings, 1)) throw new ValidationError('commentary.innings must be an integer >= 1');
  if (!isInt(c.over)) throw new ValidationError('commentary.over must be a non-negative integer');
  if (!isInt(c.ball)) throw new ValidationError('commentary.ball must be a non-negative integer');
  if (typeof c.text !== 'string') throw new ValidationError('commentary.text must be a string');
  return {
    ballId: c.ballId, sequence: c.sequence, revision: c.revision, innings: c.innings,
    over: c.over, ball: c.ball, text: c.text,
  };
}
