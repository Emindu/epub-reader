/* The line under a paper's date: when it was made, and a button to look for newer stories. */

/** Why something could not be fetched, in words for the reader. */
export const plainReason = (error: unknown) => !navigator.onLine ? 'You are offline.'
  : error instanceof TypeError ? 'The server could not be reached. Check your connection.' : String((error as Error)?.message || error);

export function freshRow(id: string, press: () => void): (state: { shown: boolean; madeAt?: number; busy: boolean; note: string }) => void {
  const row = document.getElementById(id)!;
  const says = row.querySelector('p')!, button = row.querySelector('button')!;
  let focused = false;          // a disabled button loses the focus, so it gets it back
  button.addEventListener('click', () => { focused = document.activeElement === button; press(); });
  return ({ shown, madeAt, busy, note }) => {
    row.hidden = !shown;
    const made = madeAt ? `Updated ${new Date(madeAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : '';
    const text = busy ? 'Getting the newest stories…' : [made, note].filter(Boolean).join('. ');
    if (says.textContent !== text) says.textContent = text;
    button.disabled = busy;
    if (busy || !focused) return;
    focused = false;
    if (shown && (!document.activeElement || document.activeElement === document.body)) button.focus({ preventScroll: true });
  };
}
