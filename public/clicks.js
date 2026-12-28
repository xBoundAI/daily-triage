// One double click acts on one card.
//
// When a card leaves, the next one slides under your pointer. So the second
// click of a double click, or a very quick second tap, must do nothing.

export const PAUSE = 700; // milliseconds

export function clickGuard(clock = () => performance.now()) {
  let moved = -Infinity;
  return {
    // Call this when the cards have moved.
    cardsMoved: () => (moved = clock()),
    // detail is the browser's own count: 2 for the second click of a double click.
    ignores: (detail) => detail > 1 || clock() - moved < PAUSE,
  };
}
