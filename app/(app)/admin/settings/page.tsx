'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { responseError } from '@/lib/ui/errors';
import { GEMINI_MODELS } from '@/lib/gemini/models';

const JSON_HEADERS = { 'content-type': 'application/json' };
const vn = (n: number) => String(n).replace('.', ',');

type Meta = { value: number | string; default: number | string; min?: number; max?: number };
type SettingsResponse = { settings: Record<'optionCount' | 'burnInSeconds' | 'sceneThreshold' | 'geminiModel' | 'clipConcurrency', Meta> };
type Field = 'optionCount' | 'burnInSeconds' | 'sceneThreshold' | 'geminiModel' | 'clipConcurrency';

const FIELDS: { key: Field; label: string; integer?: boolean; text?: boolean }[] = [
  { key: 'optionCount', label: 'Số phương án bình luận', integer: true },
  { key: 'burnInSeconds', label: 'Số giây hiển thị số' },
  { key: 'sceneThreshold', label: 'Ngưỡng tách cảnh' },
  { key: 'clipConcurrency', label: 'Số đoạn xử lý song song', integer: true },
  { key: 'geminiModel', label: 'Model Gemini', text: true },
];
const FALLBACK_RANGE: Record<Exclude<Field, 'geminiModel'>, [number, number]> = { optionCount: [3, 5], burnInSeconds: [0.5, 30], sceneThreshold: [0.05, 0.95], clipConcurrency: [1, 20] };
const MODEL_RE = /^[A-Za-z0-9._\-/]+$/;

function validate(f: (typeof FIELDS)[number], raw: string, meta?: Meta): { value?: number | string; error?: string } {
  if (f.text) {
    const v = raw.trim();
    if (!v || v.length > 100 || !MODEL_RE.test(v)) return { error: 'Tên model chỉ gồm chữ, số, . _ - /' };
    return { value: v };
  }
  const [dMin, dMax] = FALLBACK_RANGE[f.key as keyof typeof FALLBACK_RANGE];
  const min = meta?.min ?? dMin;
  const max = meta?.max ?? dMax;
  const n = raw.trim() === '' ? NaN : Number(raw.trim().replace(',', '.'));
  const bad = !Number.isFinite(n) || n < min || n > max || (f.integer && !Number.isInteger(n));
  if (bad) return { error: f.integer ? `Giá trị phải là số nguyên từ ${vn(min)} đến ${vn(max)}` : `Giá trị phải từ ${vn(min)} đến ${vn(max)}` };
  return { value: n };
}

export default function SettingsPage() {
  const [tab, setTab] = useState<string>('general');
  return (
    <div>
      <h2 className="font-heading text-2xl font-semibold">Cài đặt</h2>
      <Tabs value={tab} onValueChange={(v) => setTab(String(v))} className="mt-4">
        <TabsList>
          <TabsTrigger value="general">Cài đặt chung</TabsTrigger>
          <TabsTrigger value="prompt">Prompt</TabsTrigger>
        </TabsList>
        <TabsContent value="general">{tab === 'general' && <GeneralSettings />}</TabsContent>
        <TabsContent value="prompt">{tab === 'prompt' && <PromptEditor />}</TabsContent>
      </Tabs>
    </div>
  );
}

function GeneralSettings() {
  const [meta, setMeta] = useState<SettingsResponse['settings'] | null>(null);
  const [values, setValues] = useState<Record<Field, string>>({ optionCount: '', burnInSeconds: '', sceneThreshold: '', geminiModel: '', clipConcurrency: '' });
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/admin/settings');
        if (!res.ok) throw new Error();
        const body = (await res.json()) as SettingsResponse;
        if (cancelled) return;
        setMeta(body.settings);
        setValues({
          optionCount: String(body.settings.optionCount.value),
          burnInSeconds: String(body.settings.burnInSeconds.value),
          sceneThreshold: String(body.settings.sceneThreshold.value),
          geminiModel: String(body.settings.geminiModel.value),
          clipConcurrency: String(body.settings.clipConcurrency.value),
        });
      } catch {
        if (!cancelled) setLoadError('Không thể tải cài đặt.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const out: Record<string, number | string> = {};
    const errs: Partial<Record<Field, string>> = {};
    for (const f of FIELDS) {
      const r = validate(f, values[f.key], meta?.[f.key]);
      if (r.error) errs[f.key] = r.error;
      else out[f.key] = r.value!;
    }
    setErrors(errs);
    setSaveError(null);
    if (Object.keys(errs).length) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/settings', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(out) });
      if (!res.ok) {
        setSaveError(await responseError(res));
        return;
      }
      toast.success('Đã lưu cài đặt.');
    } catch {
      setSaveError('Không thể kết nối máy chủ, vui lòng thử lại.');
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  if (loadError) return <p className="text-sm text-destructive">{loadError}</p>;
  if (!meta) return <p className="text-sm text-muted-foreground">Đang tải...</p>;

  const hint = (f: (typeof FIELDS)[number]) => {
    if (f.text) return `Mặc định: ${meta[f.key].default}`;
    const [dMin, dMax] = FALLBACK_RANGE[f.key as keyof typeof FALLBACK_RANGE];
    return `Từ ${vn(meta[f.key].min ?? dMin)} đến ${vn(meta[f.key].max ?? dMax)} (mặc định ${vn(Number(meta[f.key].default))})`;
  };

  return (
    <form onSubmit={save} className="max-w-xl space-y-4" noValidate>
      {FIELDS.map((f) => (
        <div key={f.key}>
          <label className="text-sm font-medium" htmlFor={`s-${f.key}`}>
            {f.label}
          </label>
          {f.key === 'geminiModel' ? (
            <>
              <select
                id={`s-${f.key}`}
                aria-label={f.label}
                aria-invalid={!!errors[f.key]}
                value={values[f.key]}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                className="flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {GEMINI_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} — {m.id}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-muted-foreground">
                {GEMINI_MODELS.find((m) => m.id === values[f.key])?.note ?? `Mặc định: ${meta[f.key].default}`}
              </p>
            </>
          ) : (
            <>
              <Input
                id={`s-${f.key}`}
                aria-label={f.label}
                aria-invalid={!!errors[f.key]}
                value={values[f.key]}
                inputMode={f.text ? 'text' : 'decimal'}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
              <p className="mt-1 text-xs text-muted-foreground">{hint(f)}</p>
            </>
          )}
          {errors[f.key] && <p className="mt-1 text-xs text-destructive">{errors[f.key]}</p>}
        </div>
      ))}
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
      <Button type="submit" disabled={saving}>
        {saving ? 'Đang lưu...' : 'Lưu cài đặt'}
      </Button>
    </form>
  );
}

type PromptName = 'describe' | 'comment';
type PromptData = {
  versions: { version: number; active: boolean; length: number }[];
  activeVersion: number | null;
  activeBody: string;
  fileDefaultBody: string;
};
const PROMPT_LABEL: Record<PromptName, string> = { describe: 'Prompt mô tả (describe)', comment: 'Prompt bình luận (comment)' };
const PROMPT_MIN = 20;
const PROMPT_MAX = 60000;

function PromptEditor() {
  const [name, setName] = useState<PromptName>('describe');
  const [data, setData] = useState<PromptData | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const seq = useRef(0);

  const load = useCallback(async (n: PromptName) => {
    const mine = ++seq.current;
    try {
      const res = await fetch(`/api/admin/prompts?name=${n}`);
      if (!res.ok) {
        const msg = await responseError(res);
        if (mine === seq.current) setError(msg);
        return;
      }
      const body = (await res.json()) as PromptData;
      if (mine !== seq.current) return; // stale response for a previously selected prompt
      setData(body);
      setDraft(body.activeBody);
      setError(null);
    } catch {
      if (mine === seq.current) setError('Không thể tải prompt.');
    }
  }, []);

  useEffect(() => {
    setData(null);
    void load(name);
  }, [name, load]);

  async function post(payload: object, okMsg: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/prompts', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name, ...payload }) });
      if (!res.ok) {
        setError(await responseError(res));
        return;
      }
      toast.success(okMsg);
      await load(name);
    } catch {
      setError('Không thể kết nối máy chủ, vui lòng thử lại.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const trimmed = draft.trim();
  const missingN = name === 'describe' && !trimmed.includes('{N}');
  const tooShort = trimmed.length < PROMPT_MIN;
  const tooLong = trimmed.length > PROMPT_MAX;
  const problem = tooShort
    ? `Prompt cần ít nhất ${PROMPT_MIN} ký tự`
    : tooLong
      ? `Prompt tối đa ${PROMPT_MAX} ký tự`
      : missingN
        ? 'Prompt mô tả phải chứa {N}'
        : null;

  return (
    <div className="max-w-3xl space-y-4">
      <Tabs value={name} onValueChange={(v) => setName(v as PromptName)}>
        <TabsList>
          {(Object.keys(PROMPT_LABEL) as PromptName[]).map((n) => (
            <TabsTrigger key={n} value={n} disabled={busy}>
              {PROMPT_LABEL[n]}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!data ? (
        !error && <p className="text-sm text-muted-foreground">Đang tải...</p>
      ) : (
        <>
          <div className="rounded-lg border">
            <p className="border-b px-3 py-2 text-sm font-medium">Các phiên bản</p>
            {data.versions.length === 0 ? (
              <p className="px-3 py-2 text-sm text-muted-foreground">Đang dùng prompt mặc định từ file.</p>
            ) : (
              <ul>
                {data.versions.map((v) => (
                  <li key={v.version} className="flex items-center gap-3 border-b px-3 py-2 text-sm last:border-b-0">
                    <span>Phiên bản {v.version}</span>
                    <span className="text-xs text-muted-foreground">{v.length} ký tự</span>
                    {v.active ? (
                      <Badge>Đang dùng</Badge>
                    ) : (
                      <Button variant="outline" size="sm" className="ml-auto" disabled={busy} onClick={() => void post({ activate: v.version }, 'Đã kích hoạt phiên bản.')}>
                        Kích hoạt
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <Textarea aria-label="Nội dung prompt" className="min-h-64 font-mono text-xs" value={draft} onChange={(e) => setDraft(e.target.value)} />
            <div className="mt-1 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
              <span>{draft.length} ký tự</span>
              {name === 'describe' && <span>Prompt mô tả phải chứa {'{N}'} (số đoạn của video).</span>}
            </div>
            {problem && <p className="mt-1 text-xs text-destructive">{problem}</p>}
          </div>

          <div className="flex flex-wrap gap-2">
            <Button disabled={busy || !!problem} onClick={() => void post({ body: trimmed }, 'Đã lưu phiên bản mới.')}>
              Lưu thành phiên bản mới
            </Button>
            <Button
              variant="outline"
              disabled={busy || data.activeVersion === null}
              onClick={() => void post({ restoreDefault: true }, 'Đã khôi phục prompt mặc định.')}
            >
              Khôi phục mặc định (file)
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
