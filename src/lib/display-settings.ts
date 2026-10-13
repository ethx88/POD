import {useEffect, useState} from 'react';

export interface DisplaySettings { snapPx: number; rotateSnap: number; previewFps: number }
export const DISPLAY_DEFAULTS: DisplaySettings = {snapPx: 8, rotateSnap: 15, previewFps: 12};
export const ROTATE_SNAP_OPTIONS = [0, 5, 15, 45];

const STORAGE_KEY = 'pod.display-settings';
const listeners = new Set<(value: DisplaySettings) => void>();
let current = read();

function clamp(value: number, min: number, max: number, fallback: number) { return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback; }

function read(): DisplaySettings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<DisplaySettings>;
    return {
      snapPx: clamp(Number(raw.snapPx), 2, 20, DISPLAY_DEFAULTS.snapPx),
      rotateSnap: ROTATE_SNAP_OPTIONS.includes(Number(raw.rotateSnap)) ? Number(raw.rotateSnap) : DISPLAY_DEFAULTS.rotateSnap,
      previewFps: clamp(Number(raw.previewFps), 2, 30, DISPLAY_DEFAULTS.previewFps),
    };
  } catch { return {...DISPLAY_DEFAULTS}; }
}

export function getDisplaySettings() { return current; }
export function setDisplaySettings(patch: Partial<DisplaySettings>) {
  current = {...current, ...patch};
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(current)); } catch { /* storage may be unavailable */ }
  listeners.forEach((listener) => listener(current));
}

export function useDisplaySettings() {
  const [value, setValue] = useState(current);
  useEffect(() => { listeners.add(setValue); setValue(current); return () => { listeners.delete(setValue); }; }, []);
  return value;
}
