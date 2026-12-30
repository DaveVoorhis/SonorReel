import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Film, Loader2, Sparkles, X } from 'lucide-react';

export type SceneTextField = 'lyrics' | 'description';

interface SceneTextZoomModalProps {
  field: SceneTextField;
  sceneNumber: number;
  sceneTitle: string;
  timeRangeLabel: string;
  lyricsValue: string;
  descriptionValue: string;
  enhancing: boolean;
  onChangeField: (field: SceneTextField) => void;
  onCommitField: (field: SceneTextField, value: string) => Promise<void> | void;
  onEnhance: () => Promise<string | null>;
  onClose: () => void;
}

export const SceneTextZoomModal: React.FC<SceneTextZoomModalProps> = ({
  field,
  sceneNumber,
  sceneTitle,
  timeRangeLabel,
  lyricsValue,
  descriptionValue,
  enhancing,
  onChangeField,
  onCommitField,
  onEnhance,
  onClose,
}) => {
  const latestPropsRef = useRef({ lyricsValue, descriptionValue });
  latestPropsRef.current = { lyricsValue, descriptionValue };

  const initialValue = field === 'lyrics' ? lyricsValue : descriptionValue;
  const [text, setText] = useState(initialValue);
  const [baseline, setBaseline] = useState(initialValue);

  const textRef = useRef(text);
  textRef.current = text;
  const baselineRef = useRef(baseline);
  baselineRef.current = baseline;
  const fieldRef = useRef<SceneTextField>(field);
  fieldRef.current = field;
  const onCommitFieldRef = useRef(onCommitField);
  onCommitFieldRef.current = onCommitField;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const backdropMouseDownRef = useRef(false);

  useEffect(() => {
    const nextVal =
      field === 'lyrics'
        ? latestPropsRef.current.lyricsValue
        : latestPropsRef.current.descriptionValue;
    setText(nextVal);
    setBaseline(nextVal);
    textRef.current = nextVal;
    baselineRef.current = nextVal;
    const el = textareaRef.current;
    if (el) {
      el.focus();
      el.scrollTop = 0;
    }
  }, [field]);

  const handleClose = () => {
    if (textRef.current !== baselineRef.current) {
      void onCommitFieldRef.current(fieldRef.current, textRef.current);
    }
    onCloseRef.current();
  };

  const handleSwitchField = (nextField: SceneTextField) => {
    if (nextField === field) return;
    if (textRef.current !== baselineRef.current) {
      void onCommitField(field, textRef.current);
    }
    onChangeField(nextField);
  };

  const handleRevert = () => {
    setText(baseline);
    textRef.current = baseline;
    textareaRef.current?.focus();
  };

  const handleEnhanceClick = async () => {
    if (enhancing) return;
    if (textRef.current !== baselineRef.current) {
      const committed = textRef.current;
      await onCommitField('description', committed);
      setBaseline(committed);
      baselineRef.current = committed;
    }
    const enhanced = await onEnhance();
    if (enhanced !== null && fieldRef.current === 'description') {
      setText(enhanced);
      setBaseline(enhanced);
      textRef.current = enhanced;
      baselineRef.current = enhanced;
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Enter')) {
        e.preventDefault();
        e.stopPropagation();
        if (textRef.current !== baselineRef.current) {
          void onCommitFieldRef.current(fieldRef.current, textRef.current);
        }
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const counts = useMemo(() => {
    const chars = text.length;
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const lines = text.length === 0 ? 0 : text.split(/\r?\n/).length;
    return { lines, words, chars };
  }, [text]);

  const isLyrics = field === 'lyrics';
  const isDirty = text !== baseline;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        backdropMouseDownRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdropMouseDownRef.current && e.target === e.currentTarget) {
          handleClose();
        }
        backdropMouseDownRef.current = false;
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="scene-text-zoom-title"
        className="flex h-[80vh] max-h-[760px] w-full max-w-4xl flex-col gap-3 rounded-2xl border border-[#2a3040] bg-[#141720] p-5 shadow-2xl"
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {isLyrics ? (
              <FileText className="h-5 w-5 shrink-0 text-amber-400" />
            ) : (
              <Film className="h-5 w-5 shrink-0 text-indigo-400" />
            )}
            <h2
              id="scene-text-zoom-title"
              className="text-base font-semibold text-white"
            >
              {isLyrics ? 'Lyrics in Scene' : 'Visual Scene Description'}
            </h2>
            <span className="inline-flex h-5 items-center rounded-md bg-amber-500/20 px-1.5 text-[10px] font-bold font-mono-time text-amber-300">
              SCENE {sceneNumber}
            </span>
            <span className="truncate text-xs font-medium text-slate-300">
              {sceneTitle}
            </span>
            <span className="rounded bg-[#1c202c] px-1.5 py-0.5 text-[10px] font-mono-time text-slate-400">
              {timeRangeLabel}
            </span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close expanded editor"
            title="Save & close (Esc)"
            className="shrink-0 text-slate-400 transition hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-[#2a3040] bg-[#0b0d12] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => handleSwitchField('lyrics')}
              className={`rounded-md px-3 py-1 font-medium transition ${
                isLyrics
                  ? 'bg-amber-500/20 text-amber-200 ring-1 ring-amber-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Lyrics in Scene
            </button>
            <button
              type="button"
              onClick={() => handleSwitchField('description')}
              className={`rounded-md px-3 py-1 font-medium transition ${
                !isLyrics
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Visual Scene Description
            </button>
          </div>

          {!isLyrics && (
            <button
              type="button"
              onClick={() => void handleEnhanceClick()}
              disabled={enhancing}
              className="inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-[11px] font-medium text-indigo-300 transition hover:bg-indigo-500/25 disabled:opacity-50"
            >
              {enhancing ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              AI Enhance
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1">
          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label={isLyrics ? 'Lyrics in Scene' : 'Visual Scene Description'}
            placeholder={
              isLyrics
                ? 'Paste lyrics sung during this segment…'
                : 'Describe subject action, environment, lighting, framing…'
            }
            className={`h-full w-full resize-none rounded-xl border border-[#2a3040] bg-[#0b0d12] px-4 py-3 text-sm leading-relaxed placeholder-slate-600 outline-none ${
              isLyrics
                ? 'text-amber-100 focus:border-amber-500/70'
                : 'text-slate-100 focus:border-indigo-500'
            }`}
          />
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[#2a3040] pt-3">
          <div className="flex items-center gap-3">
            <span className="text-[11px] font-mono-time text-slate-400">
              {counts.lines} {counts.lines === 1 ? 'line' : 'lines'} · {counts.words}{' '}
              {counts.words === 1 ? 'word' : 'words'} · {counts.chars} chars
            </span>
            <span className="hidden text-[11px] text-slate-500 sm:inline">
              Esc or ⌘/Ctrl+Enter to save &amp; close
            </span>
          </div>

          <div className="flex items-center gap-2">
            {isDirty && (
              <button
                type="button"
                onClick={handleRevert}
                className="h-8 rounded-lg border border-[#2a3040] px-3 text-xs text-slate-300 transition hover:border-slate-500 hover:text-white"
              >
                Revert
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              className="h-8 rounded-lg bg-indigo-600 px-4 text-xs font-semibold text-white transition hover:bg-indigo-500"
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};
