import {startTransition, useEffect, useRef, useState} from 'react';
import type {CSSProperties} from 'react';

// Keeps the raw string while typing so the caret never jumps; commits a parsed number on blur.
export function NumberField({label, value, min, max, step = 1, integerOnly = false, suffix, disabled, onChange}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  integerOnly?: boolean;
  suffix?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  const [raw, setRaw] = useState(() => String(value));
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setRaw(String(value)); }, [value]);
  function commit(next: string) {
    editing.current = false;
    const parsed = Number(next);
    if (next.trim() === '' || !Number.isFinite(parsed) || (integerOnly && !Number.isInteger(parsed))) { setRaw(String(value)); return; }
    const bounded = Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, parsed));
    setRaw(String(bounded));
    if (bounded !== value) onChange(bounded);
  }
  return <label className="field number-field">{label}
    <span className="number-input">
      <input type="number" inputMode="decimal" value={raw} min={min} max={max} step={step} disabled={disabled}
        onFocus={() => { editing.current = true; }}
        onChange={(event) => { editing.current = true; setRaw(event.target.value); }}
        onBlur={(event) => commit(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur(); }} />
      {suffix && <small>{suffix}</small>}
    </span>
  </label>;
}

// Paints the picked color through a CSS variable and commits at most once every 120ms.
export function ColorField({label, value, ariaLabel, className, onChange}: {
  label?: string;
  value: string;
  ariaLabel?: string;
  className?: string;
  onChange: (value: string) => void;
}) {
  const [live, setLive] = useState(value);
  const timer = useRef(0);
  useEffect(() => { setLive(value); }, [value]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function handle(next: string) {
    setLive(next);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      startTransition(() => onChange(next));
    }, 120);
  }
  const control = <span className={`color-field ${className ?? ''}`} style={{'--live-color': live} as CSSProperties}>
    <input type="color" value={live} aria-label={ariaLabel ?? label ?? 'Chọn màu'} onChange={(event) => handle(event.target.value)} onBlur={(event) => { if (!timer.current) return; window.clearTimeout(timer.current); timer.current = 0; onChange(event.target.value); }} />
    <b>{live.toUpperCase()}</b>
  </span>;
  return label ? <label className="field">{label}{control}</label> : control;
}

// Paints the thumb from local state and commits the value in a transition so the slider never stutters.
export function RangeField({label, value, min, max, step = 1, suffix, onChange}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (value: number) => void;
}) {
  const [live, setLive] = useState(value);
  const editing = useRef(false);
  useEffect(() => { if (!editing.current) setLive(value); }, [value]);
  return <label className="field range-field">{label}
    <span className="range-row">
      <input type="range" min={min} max={max} step={step} value={live}
        onChange={(event) => { editing.current = true; const next = Number(event.target.value); setLive(next); startTransition(() => onChange(next)); }}
        onPointerUp={() => { editing.current = false; }}
        onBlur={() => { editing.current = false; }} />
      <output>{live}{suffix ?? ''}</output>
    </span>
  </label>;
}
