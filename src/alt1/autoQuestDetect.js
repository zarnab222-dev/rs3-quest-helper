// The index uses wiki page titles (e.g. "Cook's Assistant/Quick guide") as IDs.
function titleKey(value) {
  return (value || "").replace(/\/Quick guide$/i, "").normalize("NFKD")
    .toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

const signals = [
  ["completed", /^(?:congratulations!\s*)?you have completed(?:\s*:\s*|\s+)(.+)$/i],
  ["started", /^(?:you have started the quest\s+|quest started\s*:\s*|you begin\s+(?=["'“‘]))(.+)$/i],
];

export function detectQuestEventFromLine(line, questIndex) {
  const raw = typeof line === "string" ? line : line?.text;
  if (!raw || !Array.isArray(questIndex)) return null;
  const text = raw.trim().replace(/^\[\d{1,2}:\d{2}(?::\d{2})?\]\s*/, "");
  for (const [kind, pattern] of signals) {
    const match = pattern.exec(text);
    if (!match) continue;
    const key = titleKey(match[1]);
    if (!key) return null;
    const matches = questIndex.filter(q => q?.title && (titleKey(q.name) === key || titleKey(q.title) === key));
    if (matches.length !== 1) return null;
    const { title, name } = matches[0];
    return { kind, questTitle: title, questName: name || title.replace(/\/Quick guide$/i, "") };
  }
  return null;
}

// One watcher per chat session. Only recognized events occupy history slots,
// so ordinary chat volume cannot make an old scrollback notification fresh.
export function createQuestEventWatcher(questIndex, { capacity = 512 } = {}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError("capacity must be a positive integer");
  const seen = new Set();
  const history = [];
  let cursor = 0;

  function push(line) {
    const event = detectQuestEventFromLine(line, questIndex);
    if (!event) return null;
    const key = event.kind + "/" + event.questTitle;
    if (seen.has(key)) return null;
    if (history.length === capacity) seen.delete(history[cursor]);
    history[cursor] = key;
    cursor = (cursor + 1) % capacity;
    seen.add(key);
    return event;
  }

  return { push, read: lines => lines.map(push).filter(Boolean) };
}
