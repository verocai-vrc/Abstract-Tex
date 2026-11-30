// A group of radio buttons that behaves the same in every webview: Tab stops once, at the chosen one, and
// the arrow keys choose the next or the one before.
//
// Found walking S18.19: in WebKitGTK, Tab landed on the first radio of a group whatever was chosen, and the
// arrows moved the focus without choosing or drawing a ring, so only Space chose. Each radio is given its
// own tabindex in the markup (`isTabStop`) and the group's `onkeydown` is `radioArrows`.

/** Whether Tab stops at the radio for `value`: the chosen one, or the first while none of them is chosen. */
export function isTabStop<T>(value: T, chosen: T | null | undefined, all: readonly T[]): boolean {
  return all.includes(chosen as T) ? value === chosen : value === all[0];
}

/** Where an arrow key goes from `current` among `count` radios, wrapping at both ends; `null` for any other key. */
export function nextRadio(count: number, current: number, key: string): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowDown' || key === 'ArrowRight') return (current + 1) % count;
  if (key === 'ArrowUp' || key === 'ArrowLeft') return (current - 1 + count) % count;
  return null;
}

/** For a `role="radiogroup"`'s `onkeydown`: an arrow key focuses and chooses the next radio, as a click would. */
export function radioArrows(event: KeyboardEvent): void {
  const group = event.currentTarget as HTMLElement;
  const radios = [...group.querySelectorAll<HTMLInputElement>('input[type="radio"]:not([disabled])')];
  const current = radios.indexOf(event.target as HTMLInputElement);
  if (current < 0) return;
  const next = nextRadio(radios.length, current, event.key);
  if (next === null) return;
  event.preventDefault();
  const radio = radios[next]!;
  radio.focus();
  // A click, so that `bind:group` and `onchange` hear of it as they do of the mouse.
  if (!radio.checked) radio.click();
}
