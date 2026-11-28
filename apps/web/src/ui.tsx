import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { initials } from "./format";

export function Button({
  variant = "default",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "default" | "primary" | "danger" | "ghost";
}) {
  return (
    <button className={`btn btn-${variant}`} {...rest}>
      {children}
    </button>
  );
}

export function Card({
  title,
  children,
  actions,
}: {
  title?: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="card">
      {(title || actions) && (
        <header className="card-head">
          {title && <h3>{title}</h3>}
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input className="input" {...props} />;
}

export function TextArea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className="input textarea" {...props} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className="input" {...props} />;
}

export function Badge({ tone = "default", children }: { tone?: string; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

function nameHue(name: string): number {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) % 360;
  }
  return hash;
}

export function Avatar({
  name,
  kind = "user",
  size = "md",
  online,
}: {
  name: string;
  kind?: "user" | "agent" | "system";
  size?: "sm" | "md" | "lg";
  online?: boolean;
}) {
  const hue = nameHue(name);
  const colors =
    kind === "system"
      ? "linear-gradient(135deg, #3b4657, #202936)"
      : `linear-gradient(135deg, hsl(${hue} 62% 54%), hsl(${(hue + 48) % 360} 68% 40%))`;
  return (
    <span className={`avatar avatar-${kind} avatar-${size}`} style={{ background: colors }}>
      {initials(name)}
      {kind === "agent" && online !== undefined ? (
        <i className={`avatar-dot ${online ? "on" : "off"}`} aria-hidden="true" />
      ) : null}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

export function ErrorBanner({ message, onClose }: { message: string; onClose?: () => void }) {
  if (!message) return null;
  return (
    <div className="error-banner">
      <span>{message}</span>
      {onClose && (
        <button className="link" onClick={onClose}>
          关闭
        </button>
      )}
    </div>
  );
}
