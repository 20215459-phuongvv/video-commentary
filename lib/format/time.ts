/** mm:ss.d (tenths of a second); hours fold into minutes (3665.0 -> "61:05.0"). */
export function formatTime(sec: number): string {
  const raw = Number.isFinite(sec) ? sec : 0;
  const tenths = Math.max(0, Math.round(raw * 10));
  const totalSec = Math.floor(tenths / 10);
  const d = tenths % 10;
  const m = Math.floor(totalSec / 60);
  return `${String(m).padStart(2, '0')}:${String(totalSec % 60).padStart(2, '0')}.${d}`;
}

/** "mm:ss.d–mm:ss.d" with an en dash. */
export function formatRange(a: number, b: number): string {
  return `${formatTime(a)}–${formatTime(b)}`;
}
