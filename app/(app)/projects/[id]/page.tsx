'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Stepper, commentStepEnabled, exportStepEnabled } from '@/components/editor/Stepper';
import { VideoPane, type VideoHandle } from '@/components/editor/VideoPane';
import { Timeline } from '@/components/editor/Timeline';
import { SegmentList } from '@/components/editor/SegmentList';
import { CommentPanel } from '@/components/comments/CommentPanel';
import { ExportPanel } from '@/components/export/ExportPanel';
import { ResizeSplit } from '@/components/editor/ResizeSplit';
import { createPlayhead } from '@/components/editor/playhead';
import { errorMessage, jobFailedMessage } from '@/lib/ui/errors';
import { useSegments } from '@/hooks/useSegments';
import { useJob } from '@/hooks/useJob';
import { useOptions } from '@/hooks/useOptions';

type Project = { id: number; title: string; mode: 'numbered' | 'raw'; status: string; durationSec: number | null; hasSource: boolean; hasProxy: boolean; hasNumbered: boolean };
type JobRow = { id: number; type: string; status: 'queued' | 'running' | 'done' | 'failed'; progress: number; error: string | null };

const MODE: Record<string, string> = { numbered: 'Đã đánh số sẵn', raw: 'Video thô' };
const STATUS: Record<string, string> = {
  uploading: 'Đang tải lên',
  assembling: 'Đang ghép tệp',
  processing: 'Đang xử lý video',
  ready_for_cuts: 'Đang tìm điểm cắt',
  ready_for_edit: 'Sẵn sàng chỉnh sửa',
  describing: 'Đang mô tả',
  described: 'Đã mô tả',
  commenting: 'Đang tạo bình luận',
  commented: 'Đã tạo bình luận',
  failed: 'Lỗi',
};
const CUT_STATUSES = ['processing', 'ready_for_cuts'];
const POLL_MS = 3000;

function ProgressBar({ value, label }: { value: number; label: string }) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>{label}</span>
      <div className="h-1.5 w-40 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-primary transition-all" style={{ width: `${Math.min(100, Math.max(0, value))}%` }} />
      </div>
      <span>{Math.round(value)}%</span>
    </div>
  );
}

export default function ProjectEditorPage() {
  const params = useParams<{ id: string }>();
  const projectId = Number(params.id);
  const { segments, loading: segLoading, error: segError, reload, setSegments } = useSegments(projectId);

  const [project, setProject] = useState<Project | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [step, setStep] = useState<number | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null);
  const playhead = useRef(createPlayhead()).current;
  const [describeJobId, setDescribeJobId] = useState<number | null>(null);
  const [renderJobId, setRenderJobId] = useState<number | null>(null);
  const [commentJobId, setCommentJobId] = useState<number | null>(null);
  const [askOverwrite, setAskOverwrite] = useState(false);
  const [starting, setStarting] = useState(false);
  const video = useRef<VideoHandle>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const describeJob = useJob(describeJobId);
  const renderJob = useJob(renderJobId);
  const commentJob = useJob(commentJobId);
  // Options are refetched by the hook exactly once when the comment job ends.
  const { segments: optSegments, loading: optLoading, error: optError, reload: reloadOptions, setSegments: setOptSegments } = useOptions(projectId, {
    jobStatus: commentJob.status,
  });

  const refresh = useCallback(async () => {
    try {
      const [pr, jr] = await Promise.all([fetch(`/api/projects/${projectId}`), fetch(`/api/projects/${projectId}/jobs`)]);
      if (!pr.ok) throw new Error(String(pr.status));
      setProject((await pr.json()) as Project);
      if (jr.ok) {
        const list = ((await jr.json()) as { jobs: JobRow[] }).jobs;
        setJobs(list);
        const active = (t: string) => list.find((j) => j.type === t && (j.status === 'queued' || j.status === 'running'));
        const d = active('describe');
        const r = active('burn_in'); // the render job type is burn_in
        const c = active('comment');
        if (d) setDescribeJobId((cur) => cur ?? d.id);
        if (r) setRenderJobId((cur) => cur ?? r.id);
        if (c) setCommentJobId((cur) => cur ?? c.id);
      }
      setLoadError(null);
    } catch {
      setLoadError('Không tải được dự án.');
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const status = project?.status ?? '';
  const cutting = CUT_STATUSES.includes(status);

  // Cut detection runs in the background: poll until the project is editable.
  useEffect(() => {
    if (!cutting) return;
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [cutting, refresh]);

  useEffect(() => {
    if (status === 'ready_for_edit' || status === 'described') void reload();
  }, [status, reload]);

  // When a describe/render job ends, pull fresh data.
  const jobEnded = (s: string | null) => s === 'done' || s === 'failed';
  useEffect(() => {
    if (jobEnded(describeJob.status)) {
      void reload();
      void refresh();
    }
  }, [describeJob.status, reload, refresh]);
  useEffect(() => {
    if (jobEnded(renderJob.status)) void refresh();
  }, [renderJob.status, refresh]);
  useEffect(() => {
    if (jobEnded(commentJob.status)) void refresh();
  }, [commentJob.status, refresh]);

  // Segment structure changed (merge/split/move in step 2): the option list must follow.
  const structure = useMemo(() => segments.map((s) => `${s.id}:${s.startSec}:${s.endSec}:${s.description === '' ? 0 : 1}:${s.excluded ? 1 : 0}`).join('|'), [segments]);
  const prevStructure = useRef(structure);
  useEffect(() => {
    const prev = prevStructure.current;
    prevStructure.current = structure;
    // Skip the first segment load: the options hook already loads on mount.
    if (prev !== '' && prev !== structure) void reloadOptions();
  }, [structure, reloadOptions]);

  useEffect(() => {
    if (!project || step !== null) return;
    const s = project.status;
    setStep(s === 'commenting' || s === 'commented' ? 3 : s === 'described' ? 2 : 1);
  }, [project, step]);

  const running = (s: string | null, id: number | null) => id !== null && !jobEnded(s);
  const describeRunning = running(describeJob.status, describeJobId);
  const renderRunning = running(renderJob.status, renderJobId);
  const commentRunning = running(commentJob.status, commentJobId);
  const commenting = status === 'commenting';
  const busy = describeRunning || renderRunning || commentRunning || commenting || status === 'describing' || cutting;
  const describing = describeRunning || status === 'describing';

  const durationSec = project?.durationSec ?? segments[segments.length - 1]?.endSec ?? 0;
  const anyEdited = useMemo(() => segments.some((s) => s.descriptionEdited), [segments]);

  const seek = useCallback((sec: number) => video.current?.seek(sec), []);
  const getPlayhead = useCallback(() => video.current?.currentTime() ?? 0, []);
  const focusSeg = useCallback((idx: number) => setFocusedIdx(idx), []);

  // Auto-scroll the segment list to the focused segment when it changes.
  useEffect(() => {
    if (focusedIdx === null) return;
    const container = listRef.current;
    if (!container) return;
    const row = container.querySelector<HTMLElement>(`[data-segment-row="${focusedIdx}"]`);
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focusedIdx]);
  const onDescribeStarted = useCallback((id: number) => {
    setDescribeJobId(id);
    void refresh();
  }, [refresh]);
  const onCommentStarted = useCallback((id: number) => {
    setCommentJobId(id);
    void refresh();
  }, [refresh]);
  const selectStep = useCallback((n: number) => {
    setStep(n);
    if (n === 3) void reloadOptions();
  }, [reloadOptions]);
  const goToComment = useCallback((idx: number) => {
    setFocusedIdx(idx);
    selectStep(3);
  }, [selectStep]);
  const commentJobView = useMemo(
    () => ({ running: commentRunning, status: commentJob.status, progress: commentJob.progress }),
    [commentRunning, commentJob.status, commentJob.progress],
  );

  const post = async (url: string, body?: unknown): Promise<number | null> => {
    setStarting(true);
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      const d = (await res.json().catch(() => ({}))) as { jobId?: number; code?: string };
      if (!res.ok || typeof d.jobId !== 'number') {
        toast.error(errorMessage(res.status, d));
        return null;
      }
      return d.jobId;
    } catch {
      toast.error('Không thể bắt đầu tác vụ.');
      return null;
    } finally {
      setStarting(false);
    }
  };
  const startDescribe = async (overwriteEdited: boolean) => {
    setAskOverwrite(false);
    const id = await post(`/api/projects/${projectId}/describe`, overwriteEdited ? { overwriteEdited: true } : {});
    if (id !== null) {
      setDescribeJobId(id);
      void refresh();
    }
  };
  const startRender = async () => {
    const id = await post(`/api/projects/${projectId}/render`);
    if (id !== null) setRenderJobId(id);
  };

  if (!Number.isFinite(projectId)) return <p className="text-sm text-destructive">Dự án không hợp lệ.</p>;
  if (loadError && !project) return <p className="text-sm text-destructive">{loadError}</p>;
  if (!project) return <p className="text-sm text-muted-foreground">Đang tải…</p>;

  const cutJob = jobs.find((j) => j.type === 'proxy' && j.status !== 'done') ?? jobs.find((j) => j.type === 'detect_cuts');
  const failedJob = status === 'failed' ? [...jobs].filter((j) => j.status === 'failed').sort((a, b) => b.id - a.id)[0] : undefined;
  const ready = !cutting && status !== 'failed' && !['uploading', 'assembling'].includes(status);
  const commentEnabled = commentStepEnabled(segments, status);
  const exportEnabled = commentEnabled && exportStepEnabled(optSegments, commentRunning || commenting);
  const activeStep = step ?? 1;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/projects" className="text-sm text-muted-foreground hover:underline">← Dự án</Link>
        <h2 className="font-heading text-2xl font-semibold">{project.title}</h2>
        <Badge variant="outline">{MODE[project.mode] ?? project.mode}</Badge>
        <Badge variant={status === 'failed' ? 'destructive' : 'secondary'}>{STATUS[status] ?? status}</Badge>
      </div>

      <Stepper active={activeStep} onSelect={selectStep} commentEnabled={commentEnabled} exportEnabled={exportEnabled} />

      {cutting && (
        <div className="rounded-lg border bg-background p-3 text-sm" role="status">
          <p className="mb-1 font-medium">{status === 'processing' ? 'Đang tạo bản xem trước…' : 'Đang tìm điểm cắt…'}</p>
          <ProgressBar value={cutJob?.progress ?? 0} label="Tiến độ" />
        </div>
      )}
      {status === 'failed' && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive" role="alert">
          {jobFailedMessage(failedJob?.type)}
        </div>
      )}
      {['uploading', 'assembling'].includes(status) && <p className="text-sm text-muted-foreground">Video đang được tải lên…</p>}

      {activeStep === 4 && <ExportPanel projectId={projectId} segments={optSegments} onGoToComment={goToComment} />}

      {ready && activeStep <= 3 && (
        <>
          {activeStep === 1 && (() => {
            const isRaw = (project.mode as string) === 'raw';
            const hasContent =
              isRaw ||
              (renderJobId !== null && renderJob.status !== null && !jobEnded(renderJob.status)) ||
              renderJob.status === 'failed' ||
              (isRaw && project.hasNumbered && !renderRunning);
            if (!hasContent) return null;
            return (
              <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-background p-3">
                {isRaw && (
                  <Button type="button" variant="outline" disabled={busy || starting || segments.length === 0 || !project.hasSource} onClick={() => void startRender()}>
                    Xuất video có số
                  </Button>
                )}
                {renderJobId !== null && renderJob.status !== null && !jobEnded(renderJob.status) && <ProgressBar value={renderJob.progress} label="Đang xuất video" />}
                {renderJob.status === 'failed' && <span className="text-sm text-destructive" role="alert">{jobFailedMessage('render')}</span>}
                {isRaw && project.hasNumbered && !renderRunning && (
                  <a className="text-sm text-primary underline" href={`/api/projects/${projectId}/video?kind=numbered`} download>Tải video có số</a>
                )}
              </div>
            );
          })()}

          <ResizeSplit
            left={
              <div className="space-y-3">
                <VideoPane ref={video} projectId={projectId} onTime={playhead.set} />
                <div className="flex justify-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const t = video.current?.currentTime() ?? 0;
                      const prev = [...segments].reverse().find((s) => s.startSec < t - 0.1);
                      if (prev) seek(prev.startSec);
                    }}
                    disabled={segments.length === 0}
                    aria-label="Đoạn trước"
                  >
                    ◀◀ Đoạn trước
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const t = video.current?.currentTime() ?? 0;
                      const next = segments.find((s) => s.startSec > t + 0.1);
                      if (next) seek(next.startSec);
                    }}
                    disabled={segments.length === 0}
                    aria-label="Đoạn sau"
                  >
                    Đoạn sau ▶▶
                  </Button>
                </div>
                <Timeline
                  segments={segments}
                  durationSec={durationSec}
                  playhead={playhead}
                  focusedIdx={focusedIdx}
                  onSelect={(s) => {
                    setFocusedIdx(s.idx);
                    seek(s.startSec);
                  }}
                />
              </div>
            }
            right={
              <div ref={listRef} className="space-y-2 lg:pr-1 lg:pl-2">
                {activeStep === 2 && (
                  <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-background p-3">
                    <Button type="button" disabled={busy || starting || segments.length === 0 || !project.hasProxy} onClick={() => (anyEdited ? setAskOverwrite(true) : void startDescribe(false))}>
                      Mô tả tất cả đoạn
                    </Button>
                    {describeJobId !== null && describeJob.status !== null && !jobEnded(describeJob.status) && <ProgressBar value={describeJob.progress} label="Đang mô tả" />}
                    {describeJob.status === 'failed' && <span className="text-sm text-destructive" role="alert">{jobFailedMessage('describe')}</span>}
                  </div>
                )}
                {activeStep === 3 ? (
                  <CommentPanel
                    projectId={projectId}
                    segments={optSegments}
                    loading={optLoading}
                    error={optError}
                    onSegments={setOptSegments}
                    reload={reloadOptions}
                    seek={seek}
                    focusedIdx={focusedIdx}
                    onFocusSeg={focusSeg}
                    job={commentJobView}
                    describing={describing}
                    commenting={commenting}
                    onJobStarted={onCommentStarted}
                  />
                ) : segLoading ? (
                  <p className="text-sm text-muted-foreground">Đang tải…</p>
                ) : segError ? (
                  <p className="text-sm text-destructive">{segError}</p>
                ) : segments.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Chưa có đoạn nào.</p>
                ) : (
                  <SegmentList
                    projectId={projectId}
                    segments={segments}
                    onSegments={setSegments}
                    reload={reload}
                    seek={seek}
                    getPlayhead={getPlayhead}
                    busy={busy}
                    describing={describing}
                    focusedIdx={focusedIdx}
                    onFocusSeg={focusSeg}
                    onDescribeStarted={onDescribeStarted}
                    showDescription={activeStep >= 2}
                  />
                )}
              </div>
            }
          />
        </>
      )}

      <Dialog open={askOverwrite} onOpenChange={setAskOverwrite}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Một số mô tả đã được chỉnh sửa tay</DialogTitle>
            <DialogDescription>Bạn muốn ghi đè các mô tả đã chỉnh sửa bằng mô tả mới, hay giữ nguyên chúng?</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAskOverwrite(false)}>Hủy</Button>
            <Button type="button" variant="secondary" onClick={() => void startDescribe(false)}>Giữ đoạn đã sửa</Button>
            <Button type="button" onClick={() => void startDescribe(true)}>Ghi đè tất cả</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
