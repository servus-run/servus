import {
  useEffect,
  useId,
  useRef,
  type ChangeEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";

let polyfillLoaded = false;

function ensureSwitchPolyfill() {
  if (polyfillLoaded || typeof window === "undefined") return;
  if (!("switch" in HTMLInputElement.prototype)) {
    polyfillLoaded = true;
    void import("input-switch-polyfill");
  }
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") ref(value);
  else (ref as { current: T | null }).current = value;
}

export interface SwitchProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "type"> {
  ref?: Ref<HTMLInputElement>;
}

export function Switch({ ref, className, onChange, ...rest }: SwitchProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    ensureSwitchPolyfill();
    const el = inputRef.current;
    if (!el) return;

    // input-switch-polyfill dispatches a synthetic change event on pointer drag
    // and suppresses the click event (which React listens to for checkboxes).
    const onNativeChange = (event: Event) => {
      if (!event.isTrusted && onChangeRef.current) {
        onChangeRef.current({
          target: el,
          currentTarget: el,
        } as unknown as ChangeEvent<HTMLInputElement>);
      }
    };

    // Strip the polyfill's one-time inline --switch-accent snapshot so CSS
    // var(--sv-primary) tracks Light/Dark, accent preset, and forced-colors live.
    const stripInlineAccent = () => {
      if (el.style.getPropertyValue("--switch-accent")) {
        el.style.removeProperty("--switch-accent");
      }
    };

    stripInlineAccent();
    const observer = new MutationObserver(stripInlineAccent);
    observer.observe(el, { attributes: true, attributeFilter: ["style", "class"] });
    el.addEventListener("change", onNativeChange);

    return () => {
      observer.disconnect();
      el.removeEventListener("change", onNativeChange);
    };
  }, []);

  return (
    <input
      ref={(node) => {
        inputRef.current = node;
        assignRef(ref, node);
      }}
      type="checkbox"
      {...({ switch: "" } as Record<string, string>)}
      className={className ? `sv-ui-switch ${className}` : "sv-ui-switch"}
      onChange={onChange}
      {...rest}
    />
  );
}

export interface ToggleRowProps {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  name?: string;
  className?: string;
}

export function ToggleRow({
  id,
  title,
  description,
  checked,
  onChange,
  disabled = false,
  name,
  className,
}: ToggleRowProps) {
  const autoId = useId();
  const controlId = id ?? autoId;

  return (
    <label
      className={className ? `sv-ui-toggle-row ${className}` : "sv-ui-toggle-row"}
      htmlFor={controlId}
    >
      <span className="sv-ui-toggle-copy">
        <strong>{title}</strong>
        {description ? <small>{description}</small> : null}
      </span>
      <Switch
        id={controlId}
        name={name}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}
