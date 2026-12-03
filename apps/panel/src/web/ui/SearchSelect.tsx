import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, Search } from "lucide-react";

export interface SearchSelectOption<T extends string = string> {
  value: T;
  label: string;
  description?: string;
  keywords?: readonly string[];
  icon?: ReactNode;
  disabled?: boolean;
}

export interface SearchSelectProps<T extends string = string> {
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  value: T;
  options: readonly SearchSelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyLabel?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  align?: "start" | "end";
  className?: string;
}

export function SearchSelect<T extends string = string>({
  id,
  ariaLabel,
  ariaLabelledBy,
  value,
  options,
  onChange,
  placeholder = "Select...",
  searchPlaceholder = "Search...",
  emptyLabel = "No matches found",
  size = "md",
  disabled = false,
  align = "start",
  className,
}: SearchSelectProps<T>) {
  const autoId = useId();
  const controlId = id ?? autoId;
  const listboxId = `${controlId}-listbox`;

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value),
    [options, value],
  );

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((opt) => {
      if (opt.label.toLowerCase().includes(q)) return true;
      if (opt.value.toLowerCase().includes(q)) return true;
      if (opt.description?.toLowerCase().includes(q)) return true;
      if (opt.keywords?.some((kw) => kw.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const selectedIdx = filteredOptions.findIndex((opt) => opt.value === value && !opt.disabled);
    const firstEnabled = filteredOptions.findIndex((opt) => !opt.disabled);
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : Math.max(0, firstEnabled));
  }, [open, filteredOptions, value]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => searchInputRef.current?.focus());

    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        setQuery("");
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const closeMenu = (refocusTrigger = false) => {
    setOpen(false);
    setQuery("");
    if (refocusTrigger) {
      requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  const commit = (opt: SearchSelectOption<T>) => {
    if (opt.disabled) return;
    onChange(opt.value);
    closeMenu(true);
  };

  const moveHighlight = (delta: number) => {
    if (!filteredOptions.length) return;
    let next = activeIndex;
    for (let step = 0; step < filteredOptions.length; step++) {
      next = (next + delta + filteredOptions.length) % filteredOptions.length;
      if (!filteredOptions[next]?.disabled) {
        setActiveIndex(next);
        return;
      }
    }
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveHighlight(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveHighlight(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      const first = filteredOptions.findIndex((opt) => !opt.disabled);
      if (first >= 0) setActiveIndex(first);
    } else if (event.key === "End") {
      event.preventDefault();
      for (let i = filteredOptions.length - 1; i >= 0; i--) {
        if (!filteredOptions[i]?.disabled) {
          setActiveIndex(i);
          break;
        }
      }
    } else if (event.key === "Enter") {
      const target = filteredOptions[activeIndex];
      if (target && !target.disabled) {
        event.preventDefault();
        commit(target);
      }
    } else if (event.key === "Tab") {
      closeMenu(false);
    }
  };

  return (
    <div
      ref={containerRef}
      className={className ? `sv-ui-search-select ${className}` : "sv-ui-search-select"}
      data-open={open ? "true" : undefined}
    >
      <button
        ref={triggerRef}
        id={controlId}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        disabled={disabled}
        className="sv-ui-search-select-trigger"
        data-size={size}
        onClick={() => {
          if (open) closeMenu(false);
          else setOpen(true);
        }}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="sv-ui-search-select-value">
          {selectedOption?.icon ? (
            <span className="sv-ui-search-select-icon" aria-hidden="true">
              {selectedOption.icon}
            </span>
          ) : null}
          <span className="sv-ui-search-select-label">
            {selectedOption ? selectedOption.label : placeholder}
          </span>
          {selectedOption?.description ? (
            <span className="sv-ui-search-select-badge">{selectedOption.description}</span>
          ) : null}
        </span>
        <ChevronDown size={15} className="sv-ui-search-select-caret" aria-hidden="true" />
      </button>

      {open ? (
        <div className="sv-ui-search-select-popover" data-align={align}>
          <div className="sv-ui-search-select-search">
            <Search size={14} aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              value={query}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-activedescendant={
                filteredOptions[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined
              }
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={handleSearchKeyDown}
            />
          </div>

          <ul id={listboxId} role="listbox" className="sv-ui-search-select-list" aria-label={ariaLabel}>
            {filteredOptions.length ? (
              filteredOptions.map((opt, idx) => {
                const isSelected = opt.value === value;
                const isActive = idx === activeIndex;
                return (
                  <li
                    key={opt.value}
                    id={`${listboxId}-opt-${idx}`}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={opt.disabled || undefined}
                    className="sv-ui-search-select-option"
                    data-selected={isSelected ? "true" : undefined}
                    data-active={isActive ? "true" : undefined}
                    data-disabled={opt.disabled ? "true" : undefined}
                    onMouseEnter={() => {
                      if (!opt.disabled) setActiveIndex(idx);
                    }}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      commit(opt);
                    }}
                  >
                    {opt.icon ? (
                      <span className="sv-ui-search-select-icon" aria-hidden="true">
                        {opt.icon}
                      </span>
                    ) : null}
                    <span className="sv-ui-search-select-opt-label">{opt.label}</span>
                    {opt.description ? (
                      <span className="sv-ui-search-select-badge">{opt.description}</span>
                    ) : null}
                    {isSelected ? (
                      <Check size={14} className="sv-ui-search-select-check" aria-hidden="true" />
                    ) : null}
                  </li>
                );
              })
            ) : (
              <li className="sv-ui-search-select-empty" role="status">
                {emptyLabel}
              </li>
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
