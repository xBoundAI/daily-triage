// Small things every source uses.

// A failure in words that are safe to show on the board.
export class SourceError extends Error {
  refused = false; // true when the service no longer accepts the token
}

// A limit from the settings. 0 means none, and so does anything below it.
// Left blank, or not a number, it is the usual limit.
export function limit(text, usual) {
  const n = Number(text);
  return String(text ?? '').trim() === '' || !Number.isFinite(n) ? usual : Math.max(0, Math.floor(n));
}

export async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (queue.length) await fn(queue.shift());
    }),
  );
}

// Catches the common kinds of key pasted into a model name or an address, to
// say so early. It cannot know every kind, so nothing relies on it alone: the
// page names a model only after the service has answered to that name.
export function looksLikeKey(text) {
  const plain = text.replace(/sha256[:-][0-9a-f]{64}/gi, ''); // a pinned model
  return (
    /(^|[\s="'])((sk[-_]|gsk_|xai-|nvapi-|hf_|xox[a-z]-)[\w-]{16,}|AIza\w|AQ\.\w|AKIA[A-Z0-9]{16})/i.test(plain) ||
    (plain.match(/[a-z0-9]{28,}/gi) ?? []).some((run) => /[a-z]/i.test(run) && /\d/.test(run))
  );
}
