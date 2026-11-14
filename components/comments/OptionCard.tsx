'use client';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { LANGS } from '@/lib/steps/commentSchema';
import { countWords, MAX_WORDS, validateOption } from '@/lib/steps/validateComment';
import type { Lang, OptionView, PerLang } from '@/hooks/useOptions';
import { findAnchor } from './anchor';
import { LANG_LABEL, problemLabel } from './labels';

export const SAVE_DEBOUNCE_MS = 800;
export const MAX_TEXT = 400;
type Save = 'idle' | 'saving' | 'saved' | 'error' | 'invalid';
/** Problems that depend on sibling options or on generation; the server's copy is shown for these. */
const SERVER_ONLY = ['duplicate_anchor', 'too_few_options'];

function Highlighted({ text, anchor, lang }: { text: string; anchor: string; lang: Lang }) {
  const r = findAnchor(text, anchor);
  if (!r) return null;
  return (
    <p data-preview={lang} className="text-xs text-muted-foreground">
      {text.slice(0, r[0])}
      <mark className="rounded bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-700/60">{text.slice(r[0], r[1])}</mark>
      {text.slice(r[1])}
    </p>
  );
}

function OptionCardImpl({ segmentId, option, readOnly, onSelect, onSaveTexts, registerFlush }: {
  segmentId: number;
  option: OptionView;
  /** A comment job is writing options: no select, no edits. */
  readOnly: boolean;
  onSelect: (segmentId: number, optionId: number) => void;
  /** Resolves true when stored. Only changed, trimmed languages are passed. */
  onSaveTexts: (segmentId: number, optionId: number, texts: Partial<PerLang>) => Promise<boolean>;
  /**
   * Registers this card's flush so dependent actions (regenerate) can wait for pending saves. The flush
   * resolves true when the card has no unsaved edit left. Returns the unregister.
   */
  registerFlush: (fn: () => Promise<boolean>) => () => void;
}) {
  const [texts, setTexts] = useState<PerLang>(option.texts);
  const [save, setSave] = useState<Save>('idle');
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const running = useRef<Promise<void> | null>(null);
  const again = useRef(false);
  /** Texts the server is known to hold (from props or from our own acknowledged saves). */
  const known = useRef<PerLang>(option.texts);
  const latest = useRef({ segmentId, option, texts, onSaveTexts });
  latest.current = { segmentId, option, texts, onSaveTexts };

  // Take server texts (job output, refetch) unless the user has unsaved edits or a save is running.
  useEffect(() => {
    known.current = { ...option.texts };
    if (dirty.current || running.current) return;
    setTexts((cur) => (LANGS.every((l) => cur[l].trim() === option.texts[l]) ? cur : { ...option.texts }));
  }, [option.texts]);

  /** At most one save in flight; edits made meanwhile are coalesced into one follow-up save of the latest text. */
  const flush = (): Promise<void> => {
    clearTimeout(timer.current);
    if (running.current) {
      again.current = true;
      return running.current;
    }
    if (!dirty.current) return Promise.resolve();
    const p = (async () => {
      try {
        do {
          again.current = false;
          if (!dirty.current) break;
          const { segmentId: sid, option: o, texts: t, onSaveTexts: saveFn } = latest.current;
          const changed: Partial<PerLang> = {};
          for (const l of LANGS) if (t[l].trim() !== known.current[l]) changed[l] = t[l].trim();
          const vals = Object.values(changed);
          if (!vals.length) {
            dirty.current = false;
            setSave('idle');
            break;
          }
          if (vals.some((v) => !v || v.length > MAX_TEXT)) {
            setSave('invalid');
            break;
          }
          setSave('saving');
          const ok = await saveFn(sid, o.id, changed);
          if (!ok) {
            setSave('error');
            break;
          }
          known.current = { ...known.current, ...changed };
          if (latest.current.texts === t) dirty.current = false;
          setSave('saved');
        } while (again.current && dirty.current);
      } finally {
        running.current = null;
      }
    })();
    running.current = p;
    return p;
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;

  useEffect(() => {
    const off = registerFlush(async () => {
      await flushRef.current();
      return !dirty.current;
    });
    return () => {
      off();
      clearTimeout(timer.current);
      void flushRef.current();
    };
  }, [registerFlush]);

  const onChange = (l: Lang, v: string) => {
    dirty.current = true;
    setTexts((cur) => ({ ...cur, [l]: v }));
    setSave('idle');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flushRef.current(), SAVE_DEBOUNCE_MS);
  };

  const problems = useMemo(() => {
    const local = validateOption({ anchors: option.anchors, text: texts }).problems as string[];
    return [...local, ...option.problems.filter((p) => SERVER_ONLY.includes(p))];
  }, [option.anchors, option.problems, texts]);

  return (
    <div data-option-card={option.id} className={cn('space-y-2 rounded-md border p-3', option.selected && 'border-primary bg-primary/5')}>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
          <input
            type="radio"
            name={`comment-seg-${segmentId}`}
            checked={option.selected}
            disabled={readOnly}
            aria-label={`Chọn phương án ${option.optionNo}`}
            onChange={() => onSelect(segmentId, option.id)}
            className="size-4 accent-primary"
          />
          Phương án {option.optionNo}
        </label>
        {option.edited && <Badge variant="info" title="Phương án đã được chỉnh sửa tay">Đã chỉnh sửa</Badge>}
        <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
          {save === 'saving' && 'Đang lưu…'}
          {save === 'saved' && 'Đã lưu'}
          {save === 'error' && <span className="text-destructive">Lỗi lưu</span>}
          {save === 'invalid' && <span className="text-destructive">Bình luận không được để trống và tối đa {MAX_TEXT} ký tự</span>}
        </span>
      </div>
      {option.reasoning && <p className="text-xs text-muted-foreground">{option.reasoning}</p>}
      {LANGS.map((l) => {
        const n = countWords(texts[l]);
        const found = findAnchor(texts[l], option.anchors[l]) !== null;
        return (
          <div key={l} className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-medium">{LANG_LABEL[l]}</span>
              <span
                data-anchor={l}
                title="Cụm neo"
                className={cn('rounded-full px-2 py-0.5', found ? 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400' : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400')}
              >
                {option.anchors[l] || '—'}
              </span>
              <span data-words={l} className={cn('ml-auto', n > MAX_WORDS ? 'font-medium text-destructive' : 'text-muted-foreground')}>
                {n}/{MAX_WORDS} từ
              </span>
            </div>
            <Textarea
              data-lang={l}
              aria-label={`${LANG_LABEL[l]}, phương án ${option.optionNo}`}
              value={texts[l]}
              rows={2}
              readOnly={readOnly}
              className="min-h-10 resize-y"
              onBlur={() => void flushRef.current()}
              onChange={(e) => onChange(l, e.target.value)}
            />
            <Highlighted text={texts[l]} anchor={option.anchors[l]} lang={l} />
          </div>
        );
      })}
      {problems.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {problems.map((p) => (
            <Badge key={p} variant="warning">{problemLabel(p)}</Badge>
          ))}
        </div>
      )}
    </div>
  );
}

export const OptionCard = memo(OptionCardImpl);
