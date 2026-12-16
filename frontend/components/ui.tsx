import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface PageHeaderProps {
  eyebrow?: string;
  title: string;
  description: string;
  aside?: ReactNode;
}

export function PageHeader({ eyebrow, title, description, aside }: PageHeaderProps) {
  return (
    <header className="page-header">
      <div className="page-header-row">
        <div>
          {eyebrow ? <span className="page-eyebrow">{eyebrow}</span> : null}
          <h1>{title}</h1>
          <p>{description}</p>
        </div>
        {aside ? <div className="page-header-aside">{aside}</div> : null}
      </div>
    </header>
  );
}

export interface PanelProps {
  children: ReactNode;
  labelledBy?: string;
  className?: string;
  busy?: boolean;
  live?: 'polite' | 'assertive' | 'off';
  role?: string;
}

export function Panel({
  children,
  labelledBy,
  className = '',
  busy,
  live,
  role,
}: PanelProps) {
  const classes = ['panel', className].filter(Boolean).join(' ');
  return (
    <section
      className={classes}
      aria-labelledby={labelledBy}
      aria-busy={busy}
      aria-live={live}
      role={role}
    >
      {children}
    </section>
  );
}

export interface PanelHeaderProps {
  title: string;
  titleId?: string;
  subtitle?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
}

export function PanelHeader({
  title,
  titleId,
  subtitle,
  badge,
  actions,
}: PanelHeaderProps) {
  return (
    <div className="panel-header">
      <div className="panel-header-copy">
        <h2 id={titleId}>{title}</h2>
        {subtitle ? <div className="panel-subtitle">{subtitle}</div> : null}
      </div>
      {badge || actions ? (
        <div className="panel-header-actions">
          {badge}
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export type BadgeTone =
  | 'neutral'
  | 'accent'
  | 'info'
  | 'warning'
  | 'danger';

export interface StatusBadgeProps {
  tone?: BadgeTone;
  pulse?: boolean;
  icon?: ReactNode;
  children: ReactNode;
  role?: string;
  live?: 'polite' | 'off';
  title?: string;
}

export function StatusBadge({
  tone = 'neutral',
  pulse = false,
  icon,
  children,
  role,
  live,
  title,
}: StatusBadgeProps) {
  return (
    <span
      className={`badge badge-tone-${tone}`}
      role={role}
      aria-live={live}
      title={title}
    >
      {pulse ? <span className="status-dot status-dot-pulse" aria-hidden="true" /> : null}
      {icon}
      <span>{children}</span>
    </span>
  );
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  size?: 'md' | 'sm';
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  icon,
  children,
  className = '',
  type = 'button',
  ...props
}: ButtonProps) {
  const classes = [
    'btn',
    `btn-${variant}`,
    size === 'sm' ? 'btn-sm' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button type={type} className={classes} aria-busy={loading || undefined} {...props}>
      {loading ? <span className="spinner" aria-hidden="true" /> : icon}
      <span>{children}</span>
    </button>
  );
}

export interface StatTileProps {
  label: string;
  value: ReactNode;
  mono?: boolean;
  title?: string;
}

export function StatTile({ label, value, mono = false, title }: StatTileProps) {
  return (
    <div className="stat-tile">
      <dt className="stat-label">{label}</dt>
      <dd className={mono ? 'stat-value mono' : 'stat-value'} title={title}>
        {value}
      </dd>
    </div>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <dl className="stat-grid">{children}</dl>;
}

export interface NoticeProps {
  tone: 'info' | 'warning' | 'error';
  role?: 'status' | 'alert';
  live?: 'polite' | 'assertive';
  children: ReactNode;
  actions?: ReactNode;
}

export function Notice({ tone, role = 'status', live, children, actions }: NoticeProps) {
  return (
    <div className={`notice notice-${tone}`} role={role} aria-live={live}>
      <div className="notice-body">{children}</div>
      {actions ? <div className="notice-actions">{actions}</div> : null}
    </div>
  );
}

export interface ProgressBarProps {
  value: number;
  tone?: 'accent' | 'danger' | 'muted';
  maxWidth?: string;
}

export function ProgressBar({ value, tone = 'accent', maxWidth }: ProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, value));
  return (
    <div
      className="meter-track"
      style={maxWidth ? { maxWidth } : undefined}
      aria-hidden="true"
    >
      <div
        className={`meter-fill meter-fill-${tone}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
}

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="empty-state-box">
      <div className="empty-state-head">
        {icon ? <span className="empty-state-icon">{icon}</span> : null}
        <span className="empty-state-title">{title}</span>
      </div>
      <p className="empty-state-desc">{description}</p>
      {action ? <div className="empty-state-action">{action}</div> : null}
    </div>
  );
}
