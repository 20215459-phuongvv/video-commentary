/** mm:ss, rounded down to whole seconds; hours fold into minutes (3665 -> "61:05"). */
export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** "mm:ss–mm:ss" with an en dash. */
export function formatRange(a: number, b: number): string {
  return `${formatTime(a)}–${formatTime(b)}`;
}
