'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Two-column resizable layout.
 *
 * On desktop (lg+):
 * - Left col: sticky at top, height fits content (video + timeline).
 * - Right col: scrollable, max-height = viewport minus top offset.
 * - A drag handle between columns controls the left column width.
 *
 * On mobile: stacked vertically, no drag handle.
 */
export function ResizeSplit({
  left,
  right,
  initialLeftPct = 45,
  minLeftPct = 25,
  maxLeftPct = 70,
  rightMaxH = 'calc(100vh - 10rem)',
}: {
  left: React.ReactNode;
  right: React.ReactNode;
  initialLeftPct?: number;
  minLeftPct?: number;
  maxLeftPct?: number;
  /** Max-height of the scrollable right column on desktop. */
  rightMaxH?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [leftPct, setLeftPct] = useState(initialLeftPct);
  const [isDesktop, setIsDesktop] = useState(false);
  const dragging = useRef(false);

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    setIsDesktop(mq.matches);
    const handler = () => setIsDesktop(mq.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const onDown = useCallback((e: React.PointerEvent) => {
    e.preventDefault();
    dragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  }, []);

  const onMove = useCallback((e: React.PointerEvent) => {
    if (!dragging.current || !containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setLeftPct(Math.min(maxLeftPct, Math.max(minLeftPct, pct)));
  }, [minLeftPct, maxLeftPct]);

  const onUp = useCallback(() => { dragging.current = false; }, []);

  useEffect(() => () => { dragging.current = false; }, []);

  return (
    <div ref={containerRef} className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-0">
      {/* Left column: sticky */}
      <div
        style={{ width: isDesktop ? `${leftPct}%` : '100%' }}
        className="lg:shrink-0 lg:sticky lg:top-2 lg:self-start"
      >
        {left}
      </div>

      {/* Drag handle */}
      <div
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        className="hidden lg:flex lg:cursor-col-resize lg:items-stretch lg:px-0.5"
        style={{ alignSelf: 'stretch' }}
      >
        <div className="w-1 rounded-full bg-border transition-colors hover:bg-primary/50" />
      </div>

      {/* Right column: scrollable */}
      <div
        className="min-w-0 flex-1"
        style={isDesktop ? { maxHeight: rightMaxH, overflowY: 'auto' } : undefined}
      >
        {right}
      </div>
    </div>
  );
}
