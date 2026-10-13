import {createContext, useContext} from 'react';
import type {AppState, Product, ProductKind} from '../shared/types';
import type {ConfirmRequest, ViewMode} from './components/ui';

export type Page = 'home' | 'product-types' | 'designs' | 'products' | 'ai' | 'mockups' | 'templates' | 'stores' | 'orders' | 'customize' | 'settings';
export type LayoutMode = 'fluid' | 'fixed';
export type SidebarMode = 'auto' | 'open' | 'closed';
export type AiMode = 'chat' | 'design';

export interface NotifyOptions {
  error?: boolean;
  undo?: () => void | Promise<void>;
}

export interface AiDraft {
  prompt: string;
  mode: AiMode;
}

export interface Studio {
  state: AppState;
  refresh: () => Promise<void>;
  notify: (message: string, options?: NotifyOptions) => void;
  ask: (request: ConfirmRequest) => void;
  goto: (page: Page) => void;
  applyDesign: (designId?:string, typeId?:string) => void;
  openEditor: (product: Product) => void;
  createProduct: (kind: ProductKind, extra?: Partial<Product>) => Promise<void>;
  search: string;
  view: ViewMode;
  setView: (mode: ViewMode) => void;
  focus: boolean;
  setFocus: (value: boolean) => void;
  layout: LayoutMode;
  setLayout: (value: LayoutMode) => void;
  sidebar: SidebarMode;
  setSidebar: (value: SidebarMode) => void;
  workspaceWidth: number;
  aiDraft: AiDraft | null;
  sendToAI: (prompt: string, mode?: AiMode) => void;
  clearAiDraft: () => void;
  /** Delete a record and offer an undo that re-creates it verbatim. */
  removeWithUndo: (collection: string, record: {id: string}, message: string) => Promise<void>;
}

export const StudioContext = createContext<Studio | null>(null);

export function useStudio(): Studio {
  const studio = useContext(StudioContext);
  if (!studio) throw new Error('StudioContext chưa được khởi tạo.');
  return studio;
}

export const now = () => new Date().toISOString();

export const matches = (query: string, ...fields: (string | undefined | null | string[])[]) => {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => {
    if (!field) return false;
    const value = Array.isArray(field) ? field.join(' ') : field;
    return value.toLowerCase().includes(needle);
  });
};

export const byNewest = <T extends {createdAt?: string}>(items: T[]) =>
  [...items].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
