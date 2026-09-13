import {useEffect} from 'react';
import type {ReactNode} from 'react';
import {ArrowUpRight, LayoutGrid, LoaderCircle, Plus, Rows3, X} from 'lucide-react';

export type ViewMode = 'grid' | 'table';

export function PageHeader({title, description, actions}: {title: string; description?: string; actions?: ReactNode}) {
  return (
    <header className="page-header">
      <div>
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </header>
  );
}

export interface ChipOption {
  id: string;
  label: string;
  count?: number;
}

export function Chips({options, value, onChange}: {options: ChipOption[]; value: string; onChange: (id: string) => void}) {
  return (
    <>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`chip ${value === option.id ? 'active' : ''}`}
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
        >
          {option.label}
          {option.count !== undefined && <small>{option.count}</small>}
        </button>
      ))}
    </>
  );
}

export function Segmented<T extends string>({options, value, onChange, wide, ariaLabel}: {
  options: {id: T; label: ReactNode; title?: string}[];
  value: T;
  onChange: (id: T) => void;
  wide?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div className={`segmented ${wide ? 'wide' : ''}`} role="tablist" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="tab"
          title={option.title}
          aria-selected={value === option.id}
          className={value === option.id ? 'active' : ''}
          onClick={() => onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function ViewToggle({value, onChange}: {value: ViewMode; onChange: (mode: ViewMode) => void}) {
  return (
    <Segmented<ViewMode>
      ariaLabel="Kiểu hiển thị"
      value={value}
      onChange={onChange}
      options={[
        {id: 'grid', label: <><LayoutGrid size={14} /> Lưới</>},
        {id: 'table', label: <><Rows3 size={14} /> Bảng</>},
      ]}
    />
  );
}

export type StatusTone = 'draft' | 'ready' | 'synced' | 'pending' | 'running' | 'error';

export function StatusPill({tone, children}: {tone: StatusTone; children: ReactNode}) {
  return <span className={`status-pill ${tone}`}>{children}</span>;
}

export function IconButton({label, onClick, danger, disabled, children}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button type="button" className={`icon-button ${danger ? 'danger' : ''}`} title={label} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

export type ModalWidth = 440 | 520 | 560 | 600 | 680 | 760 | 820;

export function Modal({title, width = 560, onClose, children}: {
  title: string;
  width?: ModalWidth;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <section role="dialog" aria-modal="true" aria-label={title} className={`modal w${width}`}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Đóng"><X size={18} /></button>
        </div>
        {children}
      </section>
    </div>
  );
}

export interface ConfirmRequest {
  title: string;
  description: string;
  action: string;
  onConfirm: () => void;
}

export function Confirm({request, onCancel}: {request: ConfirmRequest; onCancel: () => void}) {
  return (
    <div className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <section role="alertdialog" aria-modal="true" aria-label={request.title} className="modal w440 confirm">
        <h2>{request.title}</h2>
        <p>{request.description}</p>
        <div className="modal-foot" style={{marginTop: 20}}>
          <button type="button" className="button" onClick={onCancel}>Hủy</button>
          <button type="button" className="button danger" onClick={() => { request.onConfirm(); onCancel(); }}>{request.action}</button>
        </div>
      </section>
    </div>
  );
}

export interface ToastState {
  message: string;
  error?: boolean;
  undo?: () => void;
}

export function Toast({toast, onClose}: {toast: ToastState; onClose: () => void}) {
  useEffect(() => {
    const timer = window.setTimeout(onClose, toast.undo ? 7000 : 4500);
    return () => window.clearTimeout(timer);
  }, [toast, onClose]);
  return (
    <div className="toast" role="status">
      <span>{toast.message}</span>
      {toast.undo && <button type="button" className="undo" onClick={() => { toast.undo?.(); onClose(); }}>Hoàn tác</button>}
      <button type="button" className="close" onClick={onClose} aria-label="Đóng thông báo"><X size={15} /></button>
    </div>
  );
}

export function Empty({icon, title, description, action, onAction}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      <p>{description}</p>
      {action && onAction && <button type="button" className="button primary" onClick={onAction}><Plus size={16} />{action}</button>}
    </div>
  );
}

export function TableWrap({head, children, minWidth}: {head: ReactNode; children: ReactNode; minWidth?: number}) {
  return (
    <div className="table-wrap">
      <table style={minWidth ? {minWidth} : undefined}>
        <thead><tr>{head}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function Submit({busy, children}: {busy?: boolean; children: ReactNode}) {
  return (
    <button className="button primary" type="submit" disabled={busy}>
      {busy ? <LoaderCircle size={16} className="spin" /> : <ArrowUpRight size={16} />}{children}
    </button>
  );
}
