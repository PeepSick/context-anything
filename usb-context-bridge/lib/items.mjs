// Stable identifiers for task items and open questions.
//
// pendingSteps stays a string array, as in 0.3.0. The IDs are stored beside it
// in taskState.itemIds ([{ id, text }]). A record written by 0.3.0 has no
// itemIds: its IDs are derived from the item text, and are stored unchanged on
// the next write, so no migration is needed.
import crypto from 'node:crypto';

export const ANSWERED_QUESTION_LIMIT = 5;

export function itemId(prefix, text) {
  return `${prefix}-${crypto.createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 8)}`;
}

function newItem(text, taken) {
  const base = itemId('P', text);
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);
  return { id, text };
}

export function pendingItems(taskState) {
  const stored = new Map();
  for (const item of taskState?.itemIds || []) {
    if (!stored.has(item.text)) stored.set(item.text, []);
    stored.get(item.text).push(item.id);
  }
  const taken = new Set((taskState?.itemIds || []).map((item) => item.id));
  return (taskState?.pendingSteps || []).map((text) => {
    const id = stored.get(text)?.shift();
    return id ? { id, text } : newItem(text, taken);
  });
}

export function setPendingItems(taskState, items) {
  taskState.pendingSteps = items.map((item) => item.text);
  taskState.itemIds = items.map(({ id, text }) => ({ id, text }));
}

export function addPendingItem(items, text) {
  return [...items, newItem(text, new Set(items.map((item) => item.id)))];
}

// The whole list was replaced (dashboard or HTTP update). Unchanged texts keep
// their ID wherever they moved. An edited line keeps its ID when, between the
// same unchanged neighbours, as many lines disappeared as appeared. Lines that
// moved to the completed list are never treated as edits.
export function replacePendingItems(oldItems, texts, completed = []) {
  const unused = [...oldItems];
  const result = texts.map((text) => {
    const at = unused.findIndex((item) => item.text === text);
    return at < 0 ? { id: null, text } : unused.splice(at, 1)[0];
  });
  const gone = new Set(unused.filter((item) => !completed.includes(item.text)).map((item) => item.id));
  const keptIds = new Set(result.map((item) => item.id).filter(Boolean));

  const gaps = (items, isChanged) => {
    const map = new Map();
    let anchor = '';
    items.forEach((item, index) => {
      if (keptIds.has(item.id)) anchor = item.id;
      else if (isChanged(item)) map.set(anchor, [...(map.get(anchor) || []), index]);
    });
    return map;
  };
  const before = gaps(oldItems, (item) => gone.has(item.id));
  const after = gaps(result, (item) => !item.id);
  for (const [anchor, indexes] of after) {
    const old = before.get(anchor);
    if (old?.length !== indexes.length) continue;
    indexes.forEach((index, n) => {
      result[index] = { id: oldItems[old[n]].id, text: result[index].text };
    });
  }

  const taken = new Set([...oldItems, ...result].map((item) => item.id).filter(Boolean));
  return result.map((item) => (item.id ? item : newItem(item.text, taken)));
}

export function openQuestions(taskState) {
  return (taskState?.openQuestions || []).filter((q) => q.status !== 'CLOSED');
}

export function answeredQuestions(taskState) {
  return (taskState?.openQuestions || []).filter((q) => q.status === 'CLOSED').slice(-ANSWERED_QUESTION_LIMIT);
}
