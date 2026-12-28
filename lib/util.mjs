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
