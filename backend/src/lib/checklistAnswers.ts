/**
 * How a line of a head's own checklist can be answered. The heads write the questions; which answers
 * there are is decided here, so every list can be counted the same way in the reports.
 */
export interface AnswerOption { value: string; label: string; good: boolean }
/** `na`: may be left out of a day. `remark`: has a box for a remark. */
export interface AnswerType { key: string; label: string; input: 'choice' | 'number' | 'text'; options: AnswerOption[]; na: boolean; remark: boolean }

const choice = (key: string, label: string, options: [string, string, boolean][]): AnswerType => ({ key, label, input: 'choice', options: options.map(([value, text, good]) => ({ value, label: text, good })), na: true, remark: false });
/** Started and not finished: neither done nor left undone. */
export const WIP = 'wip';
export const ANSWER_TYPES: AnswerType[] = [
  choice('done', 'Done, Not done', [['done', 'Done', true], ['not_done', 'Not done', false]]),
  choice('yesno', 'Yes, No', [['yes', 'Yes', true], ['no', 'No', false]]),
  choice('rating', 'Good, Average, Poor', [['good', 'Good', true], ['average', 'Average', true], ['poor', 'Poor', false]]),
  { key: 'number', label: 'A number', input: 'number', options: [], na: true, remark: false },
  { key: 'text', label: 'A short text', input: 'text', options: [], na: true, remark: false },
  { ...choice('progress', 'Completed, WIP, Not completed', [['completed', 'Completed', true], [WIP, 'WIP', false], ['not_completed', 'Not completed', false]]), na: false, remark: true },
];
export const ANSWER_KEYS = ANSWER_TYPES.map((t) => t.key) as [string, ...string[]];
/** A line can be left out of a day this way; it then counts neither as done nor as open. */
export const NA = 'na';
const typeOf = (key: string) => ANSWER_TYPES.find((t) => t.key === key) ?? ANSWER_TYPES[0];

export type Result = 'done' | 'wip' | 'not_done' | 'na' | 'open';
/** What a saved mark means. Days before the answers existed only know done or not. */
export function readAnswer(typeKey: string, done: boolean, answer: string | null): { answer: string | null; label: string | null; result: Result } {
  const type = typeOf(typeKey);
  if (answer === NA) return { answer, label: 'NA', result: 'na' };
  if (!answer) return done ? { answer: type.options.find((o) => o.good)?.value ?? null, label: 'Done', result: 'done' } : { answer: null, label: null, result: 'open' };
  // The kind of answer may have been changed since; the old answer keeps its words.
  const option = [...type.options, ...ANSWER_TYPES.flatMap((t) => t.options)].find((o) => o.value === answer);
  return { answer, label: option?.label ?? answer, result: done ? 'done' : answer === WIP ? 'wip' : 'not_done' };
}

/** Checks an answer of the phone; null takes it away again. Returns what is stored, or an error text. */
export function checkAnswer(typeKey: string, raw: string | null): { answer: string | null; done: boolean } | string {
  const type = typeOf(typeKey);
  const value = raw?.replace(/\s+/g, ' ').trim() || null;
  if (value === null) return { answer: null, done: false };
  if (type.na && value.toLowerCase() === NA) return { answer: NA, done: false };
  if (type.input === 'choice') {
    const option = type.options.find((o) => o.value === value);
    return option ? { answer: option.value, done: option.good } : 'Choose one of the answers.';
  }
  if (type.input === 'number' && !/^\d{1,9}(\.\d{1,2})?$/.test(value)) return 'Enter a number.';
  return value.length > 200 ? 'Use at most 200 letters.' : { answer: value, done: true };
}
