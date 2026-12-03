import { useId, type ReactNode } from "react";

export interface SettingsSectionProps {
  id?: string;
  headingId?: string;
  ariaLabel?: string;
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  compactHeader?: boolean;
  className?: string;
  children: ReactNode;
}

export function SettingsSection({
  id,
  headingId,
  ariaLabel,
  title,
  description,
  icon,
  actions,
  compactHeader = false,
  className,
  children,
}: SettingsSectionProps) {
  const autoHeadingId = useId();
  const resolvedHeadingId = headingId ?? (ariaLabel ? undefined : autoHeadingId);

  return (
    <section
      id={id}
      className={className ? `sv-ui-section ${className}` : "sv-ui-section"}
      aria-labelledby={resolvedHeadingId}
      aria-label={!resolvedHeadingId ? ariaLabel : undefined}
    >
      <div className="sv-ui-section-header" data-compact={compactHeader ? "true" : undefined}>
        <div className="sv-ui-section-intro">
          <div className="sv-ui-section-title-row">
            {icon ? (
              <span className="sv-ui-section-icon" aria-hidden="true">
                {icon}
              </span>
            ) : null}
            <h3 id={resolvedHeadingId} className="sv-ui-section-title">
              {title}
            </h3>
          </div>
          {description ? <p className="sv-ui-section-desc">{description}</p> : null}
        </div>
        {actions ? <div className="sv-ui-section-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function SettingsSubpanel({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ? `sv-ui-subpanel ${className}` : "sv-ui-subpanel"}>
      {children}
    </div>
  );
}

export function DetailList({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className ? `sv-ui-detail-list ${className}` : "sv-ui-detail-list"}>
      {children}
    </div>
  );
}

export function DetailRow({
  label,
  value,
  mono = false,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  mono?: boolean;
  className?: string;
}) {
  return (
    <div className={className ? `sv-ui-detail-row ${className}` : "sv-ui-detail-row"}>
      <span className="sv-ui-detail-label">{label}</span>
      <span className={mono ? "sv-ui-detail-value is-mono" : "sv-ui-detail-value"}>{value}</span>
    </div>
  );
}

export type StatusPillTone = "neutral" | "success" | "accent" | "warning" | "danger";

export function StatusPill({
  tone = "neutral",
  role,
  className,
  children,
}: {
  tone?: StatusPillTone;
  role?: "status";
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      role={role}
      className={className ? `sv-ui-pill ${className}` : "sv-ui-pill"}
      data-tone={tone}
    >
      {children}
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  className?: string;
}) {
  return (
    <div className={className ? `sv-ui-empty ${className}` : "sv-ui-empty"}>
      {icon ? (
        <span className="sv-ui-empty-icon" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      <div className="sv-ui-empty-copy">
        <strong>{title}</strong>
        {description ? <p>{description}</p> : null}
      </div>
    </div>
  );
}
