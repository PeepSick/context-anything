// Stable identifiers for task items and open questions.
//
// The ID is derived from the item text, so records written by 0.3.0 get IDs
// without any migration and the stored shape of pendingSteps stays a string
// array. An item keeps its ID for as long as its text is unchanged.
import crypto from 'node:crypto';

export const ANSWERED_QUESTION_LIMIT = 5;

export function itemId(prefix, text) {
  return `${prefix}-${crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 8)}`;
}

export function pendingItems(taskState) {
  return (taskState?.pendingSteps || []).map((text) => ({ id: itemId('P', text), text }));
}

export function openQuestions(taskState) {
  return (taskState?.openQuestions || []).filter((q) => q.status !== 'CLOSED');
}

export function answeredQuestions(taskState) {
  return (taskState?.openQuestions || []).filter((q) => q.status === 'CLOSED').slice(-ANSWERED_QUESTION_LIMIT);
}
