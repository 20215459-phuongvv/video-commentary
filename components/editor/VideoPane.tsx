'use client';
import { forwardRef, useImperativeHandle, useRef } from 'react';

export type VideoHandle = { seek: (sec: number) => void; currentTime: () => number };

export const VideoPane = forwardRef<VideoHandle, { projectId: number; onTime?: (sec: number) => void }>(function VideoPane({ projectId, onTime }, ref) {
  const video = useRef<HTMLVideoElement>(null);
  useImperativeHandle(ref, () => ({
    seek: (sec) => {
      if (video.current) video.current.currentTime = Math.max(0, sec);
      onTime?.(Math.max(0, sec));
    },
    currentTime: () => video.current?.currentTime ?? 0,
  }), [onTime]);

  return (
    <video
      ref={video}
      controls
      preload="metadata"
      src={`/api/projects/${projectId}/video?kind=proxy`}
      aria-label="Video xem trước"
      className="aspect-video max-h-[50vh] w-full rounded-lg bg-black"
      onTimeUpdate={(e) => onTime?.(e.currentTarget.currentTime)}
      onSeeked={(e) => onTime?.(e.currentTarget.currentTime)}
    />
  );
});
