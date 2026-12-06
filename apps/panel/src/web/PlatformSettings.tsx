import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, Globe, Link2, RotateCcw, SlidersHorizontal, Trash2, Upload } from "lucide-react";
import { brandingCapabilities } from "../shared/licensing.js";
import { useLicenseQuery } from "./LicenseSettings.js";
import {
  DEFAULT_BRANDING,
  LEGACY_DEFAULT_ACCENT_COLORS,
  type PlatformBrandingSettings,
  type SupportedLocale,
} from "../shared/platform-settings.js";
import { api, errorMessage } from "./api.js";
import { LocaleSelect, useI18n } from "./i18n.js";
import {
  ACCENT_PRESETS,
  applyAccentToRoot,
  cacheSystemAccent,
  findAccentPresetByHex,
  isHexColor,
  resolveAccentToken,
  useTheme,
} from "./theme.js";
import {
  ColorInput,
  Field,
  FieldGrid,
  FileDropzone,
  InlineActions,
  SegmentedControl,
  SettingsSection,
  StatusPill,
  TextArea,
  TextInput,
  ToggleRow,
} from "./ui/index.js";

const MAX_LOGO_BYTES = 512 * 1024;
const LOCAL_LOGO_PREFIX = "/api/v1/platform/logo";

function DefaultLogoFallback() {
  return (
    <svg width={24} height={24} viewBox="0 0 501 501" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M300.555 0.783691C411.012 0.783691 500.555 90.3268 500.555 200.784C500.555 311.241 411.012 400.784 300.555 400.784H100.555L129.844 371.494C175.119 326.219 236.526 300.784 300.555 300.784C355.783 300.784 400.555 256.012 400.555 200.784C400.555 145.555 355.783 100.784 300.555 100.784H200.555C145.326 100.784 100.555 145.555 100.555 200.784V400.784L0.554688 500.784V200.784C0.554688 90.3268 90.0977 0.783691 200.555 0.783691H300.555Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function PlatformSettings() {
  const id = useId();
  const client = useQueryClient();
  const { t } = useI18n();
  const { resolved } = useTheme();
  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const query = useQuery({
    queryKey: ["platform-branding"],
    queryFn: ({ signal }) => api<PlatformBrandingSettings>("/platform/branding", { signal }),
  });
  const licenseQuery = useLicenseQuery();
  const caps = licenseQuery.data
    ? brandingCapabilities(licenseQuery.data)
    : { canEditNameAndColor: false, canWhiteLabel: false };
  const showProLock = Boolean(licenseQuery.data && !caps.canEditNameAndColor);
  const showBusinessLock = Boolean(licenseQuery.data && !caps.canWhiteLabel);
  const upgradeUrl = licenseQuery.data?.upgradeUrl ?? "https://app.servus.run/billing";

  const savedAccentRef = useRef<string>(query.data?.accentColor ?? DEFAULT_BRANDING.accentColor);
  const previewDirtyRef = useRef(false);

  const [draft, setDraft] = useState<PlatformBrandingSettings>(DEFAULT_BRANDING);
  const [logoMode, setLogoMode] = useState<"upload" | "url">("upload");
  const [logoError, setLogoError] = useState<string | null>(null);
  const [logoPreviewFailed, setLogoPreviewFailed] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (query.data && typeof query.data.brandName === "string") {
      const normalizedAccent = LEGACY_DEFAULT_ACCENT_COLORS.includes(query.data.accentColor.toLowerCase())
        ? DEFAULT_BRANDING.accentColor
        : query.data.accentColor;
      savedAccentRef.current = normalizedAccent;
      previewDirtyRef.current = false;
      setDraft({ ...DEFAULT_BRANDING, ...query.data, accentColor: normalizedAccent });
      if (query.data.logoUrl && /^https:\/\//i.test(query.data.logoUrl)) {
        setLogoMode("url");
      }
      setLogoPreviewFailed(false);
    }
  }, [query.data]);

  // Restore saved system accent if admin previews another accent and navigates away without saving
  useEffect(() => {
    return () => {
      if (previewDirtyRef.current) {
        applyAccentToRoot(resolveAccentToken(savedAccentRef.current));
      }
    };
  }, []);

  const save = useMutation({
    mutationFn: () =>
      api<PlatformBrandingSettings>("/settings/branding", {
        method: "PUT",
        body: {
          brandName: caps.canEditNameAndColor ? draft.brandName : DEFAULT_BRANDING.brandName,
          accentColor: caps.canEditNameAndColor ? draft.accentColor : DEFAULT_BRANDING.accentColor,
          logoUrl: caps.canWhiteLabel ? (draft.logoUrl || null) : null,
          defaultLocale: draft.defaultLocale,
          maintenanceMode: caps.canWhiteLabel ? draft.maintenanceMode : DEFAULT_BRANDING.maintenanceMode,
          maintenanceTitle: caps.canWhiteLabel ? draft.maintenanceTitle : DEFAULT_BRANDING.maintenanceTitle,
          maintenanceMessage: caps.canWhiteLabel ? draft.maintenanceMessage : DEFAULT_BRANDING.maintenanceMessage,
          customErrorTitle: caps.canWhiteLabel ? draft.customErrorTitle : DEFAULT_BRANDING.customErrorTitle,
          customErrorMessage: caps.canWhiteLabel ? draft.customErrorMessage : DEFAULT_BRANDING.customErrorMessage,
        },
      }),
    onSuccess: (updated) => {
      setSaved(true);
      savedAccentRef.current = updated.accentColor;
      previewDirtyRef.current = false;
      const token = resolveAccentToken(updated.accentColor);
      applyAccentToRoot(token);
      cacheSystemAccent(token);
      client.setQueryData(["platform-branding"], updated);
    },
  });

  const uploadLogo = useMutation({
    mutationFn: (file: File) =>
      api<PlatformBrandingSettings>("/settings/branding/logo", {
        method: "POST",
        binary: file,
      }),
    onSuccess: (updated) => {
      setLogoError(null);
      setLogoPreviewFailed(false);
      setDraft((prev) => ({ ...prev, logoUrl: updated.logoUrl }));
      client.setQueryData(["platform-branding"], updated);
    },
    onError: (error) => {
      setLogoError(errorMessage(error));
    },
  });

  const removeLogo = useMutation({
    mutationFn: () =>
      api<PlatformBrandingSettings>("/settings/branding/logo", {
        method: "DELETE",
      }),
    onSuccess: (updated) => {
      setLogoError(null);
      setLogoPreviewFailed(false);
      setDraft((prev) => ({ ...prev, logoUrl: null }));
      client.setQueryData(["platform-branding"], updated);
    },
    onError: (error) => {
      setLogoError(errorMessage(error));
    },
  });

  const handleSelectLogoFile = (file: File) => {
    setLogoError(null);
    if (file.size === 0) {
      setLogoError("Selected file is empty.");
      return;
    }
    if (file.size > MAX_LOGO_BYTES) {
      setLogoError("Logo file must be 512 KB or smaller.");
      return;
    }
    uploadLogo.mutate(file);
  };

  const handleRemoveLogo = () => {
    setLogoError(null);
    setLogoPreviewFailed(false);
    if (draft.logoUrl?.startsWith(LOCAL_LOGO_PREFIX)) {
      removeLogo.mutate();
    } else {
      setSaved(false);
      setDraft((prev) => ({ ...prev, logoUrl: null }));
    }
  };

  const matchedPreset = findAccentPresetByHex(draft.accentColor);
  const activePresetIndex = matchedPreset ? ACCENT_PRESETS.findIndex((p) => p.id === matchedPreset.id) : -1;
  const focusablePresetIndex = activePresetIndex >= 0 ? activePresetIndex : 0;
  const isDefaultAccent =
    draft.accentColor.toLowerCase() === DEFAULT_BRANDING.accentColor.toLowerCase() || matchedPreset?.id === "teal";

  const previewAccent = (hex: string) => {
    if (!caps.canEditNameAndColor) return;
    setSaved(false);
    setDraft((prev) => ({ ...prev, accentColor: hex }));
    if (isHexColor(hex)) {
      previewDirtyRef.current = true;
      applyAccentToRoot(resolveAccentToken(hex));
    }
  };

  const externalLogoUrl = draft.logoUrl && /^https:\/\//i.test(draft.logoUrl) ? draft.logoUrl : "";
  const logoPreviewNode =
    draft.logoUrl && !logoPreviewFailed ? (
      <img
        src={draft.logoUrl}
        alt="Panel logo preview"
        onError={() => setLogoPreviewFailed(true)}
      />
    ) : (
      <DefaultLogoFallback />
    );

  return (
    <SettingsSection
      ariaLabel="Branding, language and status pages"
      title={t("settings.branding", "Branding, language & status pages")}
      description="Customize instance branding, system-wide accent color, default UI language (EN / PL / 简体中文), and maintenance or custom error pages."
      icon={<SlidersHorizontal size={16} aria-hidden="true" />}
      actions={
        licenseQuery.isPending ? (
          <StatusPill tone="neutral">Checking plan...</StatusPill>
        ) : showProLock || showBusinessLock ? (
          <a
            href={upgradeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="sv-ui-text-link"
          >
            Upgrade plan <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        ) : null
      }
    >
      <form
        className="sv-settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          setSaved(false);
          save.mutate();
        }}
      >
        {licenseQuery.isPending ? (
          <p className="sv-ui-description" role="status" style={{ marginTop: 0 }}>
            Checking your server license tier before unlocking Pro and Business branding controls...
          </p>
        ) : null}
        <FieldGrid columns={2}>
          <Field
            htmlFor={`${id}-brand-name`}
            label="Panel brand name"
            labelEnd={showProLock ? <StatusPill tone="accent">Pro</StatusPill> : null}
            description={
              showProLock ? (
                <>
                  Custom brand name requires Pro.{" "}
                  <a href={upgradeUrl} target="_blank" rel="noopener noreferrer" className="sv-ui-text-link">
                    Upgrade
                  </a>
                </>
              ) : undefined
            }
            required
          >
            <TextInput
              id={`${id}-brand-name`}
              value={draft.brandName}
              maxLength={60}
              required
              disabled={!caps.canEditNameAndColor}
              onChange={(e) => setDraft({ ...draft, brandName: e.target.value })}
            />
          </Field>

          <Field
            htmlFor={`${id}-locale`}
            label="Default language"
            labelIcon={<Globe size={14} />}
          >
            <LocaleSelect
              id={`${id}-locale`}
              ariaLabel="Default language"
              value={draft.defaultLocale}
              onChange={(next: SupportedLocale) => setDraft({ ...draft, defaultLocale: next })}
            />
          </Field>
        </FieldGrid>

        <div className="sv-settings-subsection">
          <div className="sv-appearance-head">
            <span className="sv-appearance-label" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span>Panel logo</span>
              {showBusinessLock ? <StatusPill tone="success">Business</StatusPill> : null}
            </span>
            <SegmentedControl
              ariaLabel="Logo source"
              value={logoMode}
              onChange={(mode) => {
                if (!caps.canWhiteLabel) return;
                setLogoMode(mode);
                setLogoError(null);
              }}
              options={[
                { value: "upload", label: "Upload file", icon: <Upload size={13} />, disabled: !caps.canWhiteLabel },
                { value: "url", label: "From URL", icon: <Link2 size={13} />, disabled: !caps.canWhiteLabel },
              ]}
            />
          </div>

          {showBusinessLock ? (
            <p className="sv-ui-description" style={{ marginBottom: 10 }}>
              Custom logos require a Business license.{" "}
              <a href={upgradeUrl} target="_blank" rel="noopener noreferrer" className="sv-ui-text-link">
                Upgrade in app.servus.run
              </a>
            </p>
          ) : null}

          {logoMode === "upload" ? (
            <FileDropzone
              accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
              label={draft.logoUrl?.startsWith(LOCAL_LOGO_PREFIX) ? "Custom logo uploaded" : "Drop a logo file here or upload from your device"}
              hint="PNG, SVG, WebP, JPG or GIF · up to 512 KB. Saved immediately for all users."
              buttonLabel={draft.logoUrl ? "Replace file" : "Choose file"}
              removeLabel="Remove"
              hasValue={Boolean(draft.logoUrl)}
              preview={logoPreviewNode}
              busy={uploadLogo.isPending || removeLogo.isPending}
              disabled={!caps.canWhiteLabel}
              error={logoError}
              onSelectFile={handleSelectLogoFile}
              onRemove={handleRemoveLogo}
            />
          ) : (
            <Field
              htmlFor={`${id}-logo-url`}
              label="Logo image URL (https://)"
              description="Enter a direct HTTPS image URL (SVG, PNG, WebP) and click Save to apply."
              descriptionId={`${id}-logo-url-help`}
              error={
                logoPreviewFailed && externalLogoUrl
                  ? "Could not load an image from this URL. Check that it points directly to an image."
                  : undefined
              }
            >
              <div className="sv-ui-url-preview-row">
                <div className="sv-ui-dropzone-preview">{logoPreviewNode}</div>
                <TextInput
                  id={`${id}-logo-url`}
                  type="url"
                  value={externalLogoUrl}
                  placeholder="https://example.com/logo.svg"
                  aria-describedby={`${id}-logo-url-help`}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={!caps.canWhiteLabel}
                  onChange={(e) => {
                    setSaved(false);
                    setLogoPreviewFailed(false);
                    setDraft({ ...draft, logoUrl: e.target.value || null });
                  }}
                />
                {draft.logoUrl ? (
                  <button
                    type="button"
                    className="button button-small"
                    disabled={!caps.canWhiteLabel}
                    onClick={handleRemoveLogo}
                    aria-label="Remove logo"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            </Field>
          )}
        </div>

        <div className="sv-settings-subsection">
          <div className="sv-appearance-head">
            <span className="sv-appearance-label" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span>System accent color</span>
              {showProLock ? <StatusPill tone="accent">Pro</StatusPill> : null}
            </span>
            <InlineActions>
              <span className="sv-appearance-hint">Applies across the entire panel for all users</span>
              {!isDefaultAccent && caps.canEditNameAndColor ? (
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => previewAccent(DEFAULT_BRANDING.accentColor)}
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  Reset default
                </button>
              ) : null}
            </InlineActions>
          </div>

          {showProLock ? (
            <p className="sv-ui-description" style={{ marginBottom: 10 }}>
              Custom accent colors require a Pro license.{" "}
              <a href={upgradeUrl} target="_blank" rel="noopener noreferrer" className="sv-ui-text-link">
                Upgrade in app.servus.run
              </a>
            </p>
          ) : null}

          <div className="sv-accent-grid" role="radiogroup" aria-label="System accent color presets">
            {ACCENT_PRESETS.map((preset, index) => {
              const selected = matchedPreset?.id === preset.id;
              const swatch = resolved === "dark" ? preset.dark : preset.light;
              const checkInk = resolved === "dark" ? preset.inkDark : preset.inkLight;
              return (
                <button
                  key={preset.id}
                  ref={(node) => {
                    radioRefs.current[index] = node;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  tabIndex={index === focusablePresetIndex ? 0 : -1}
                  className={`sv-accent-option ${selected ? "is-active" : ""}`}
                  disabled={!caps.canEditNameAndColor}
                  onClick={() => previewAccent(preset.light)}
                  onKeyDown={(event) => {
                    if (!caps.canEditNameAndColor) return;
                    let nextIndex: number | null = null;
                    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                      nextIndex = (index + 1) % ACCENT_PRESETS.length;
                    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                      nextIndex = (index - 1 + ACCENT_PRESETS.length) % ACCENT_PRESETS.length;
                    } else if (event.key === "Home") {
                      nextIndex = 0;
                    } else if (event.key === "End") {
                      nextIndex = ACCENT_PRESETS.length - 1;
                    }
                    if (nextIndex === null) return;
                    event.preventDefault();
                    const nextPreset = ACCENT_PRESETS[nextIndex]!;
                    previewAccent(nextPreset.light);
                    radioRefs.current[nextIndex]?.focus();
                  }}
                >
                  <span className="sv-accent-swatch" style={{ background: swatch, color: checkInk }} aria-hidden="true">
                    {selected ? <Check size={12} strokeWidth={2.75} /> : null}
                  </span>
                  <span>{preset.label}</span>
                </button>
              );
            })}
          </div>

          <Field
            htmlFor={`${id}-accent-hex`}
            label="Custom hex accent"
            description="Select a preset above or enter any 6-digit hex color. Click Save to apply system-wide."
            descriptionId={`${id}-accent-help`}
          >
            <ColorInput
              id={`${id}-accent-hex`}
              value={draft.accentColor}
              swatchValue={isHexColor(draft.accentColor) ? draft.accentColor : DEFAULT_BRANDING.accentColor}
              pickerAriaLabel="Accent color picker"
              ariaDescribedBy={`${id}-accent-help`}
              pattern="^#[0-9a-fA-F]{6}$"
              disabled={!caps.canEditNameAndColor}
              onChange={previewAccent}
            />
          </Field>
        </div>

        <ToggleRow
          id={`${id}-maint-flag`}
          title={
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span>Global maintenance notice flag</span>
              {showBusinessLock ? <StatusPill tone="success">Business</StatusPill> : null}
            </span>
          }
          description={
            showBusinessLock
              ? "White-label maintenance and custom error pages require a Business license."
              : "Marks the platform as under scheduled maintenance for status pages and clients."
          }
          checked={draft.maintenanceMode}
          disabled={!caps.canWhiteLabel}
          onChange={(checked) => setDraft({ ...draft, maintenanceMode: checked })}
        />

        <FieldGrid columns={2}>
          <Field
            htmlFor={`${id}-maint-title`}
            label="Maintenance page title"
            labelEnd={showBusinessLock ? <StatusPill tone="success">Business</StatusPill> : null}
            required
          >
            <TextInput
              id={`${id}-maint-title`}
              value={draft.maintenanceTitle}
              maxLength={120}
              required
              disabled={!caps.canWhiteLabel}
              onChange={(e) => setDraft({ ...draft, maintenanceTitle: e.target.value })}
            />
          </Field>
          <Field
            htmlFor={`${id}-err-title`}
            label="Error page title"
            labelEnd={showBusinessLock ? <StatusPill tone="success">Business</StatusPill> : null}
            required
          >
            <TextInput
              id={`${id}-err-title`}
              value={draft.customErrorTitle}
              maxLength={120}
              required
              disabled={!caps.canWhiteLabel}
              onChange={(e) => setDraft({ ...draft, customErrorTitle: e.target.value })}
            />
          </Field>
        </FieldGrid>

        <FieldGrid columns={2}>
          <Field htmlFor={`${id}-maint-msg`} label="Maintenance message" required>
            <TextArea
              id={`${id}-maint-msg`}
              rows={3}
              value={draft.maintenanceMessage}
              maxLength={1000}
              required
              disabled={!caps.canWhiteLabel}
              onChange={(e) => setDraft({ ...draft, maintenanceMessage: e.target.value })}
            />
          </Field>
          <Field htmlFor={`${id}-err-msg`} label="Custom error message" required>
            <TextArea
              id={`${id}-err-msg`}
              rows={3}
              value={draft.customErrorMessage}
              maxLength={1000}
              required
              disabled={!caps.canWhiteLabel}
              onChange={(e) => setDraft({ ...draft, customErrorMessage: e.target.value })}
            />
          </Field>
        </FieldGrid>

        {save.error ? (
          <div className="error-notice" role="alert" style={{ margin: 0 }}>
            {errorMessage(save.error)}
          </div>
        ) : null}

        <div className="sv-ui-form-footer">
          <div className="sv-ui-form-footer-links">
            <a
              href="/api/v1/platform/status-page?mode=maintenance"
              target="_blank"
              rel="noreferrer"
              className="sv-ui-text-link"
            >
              Preview maintenance page <ArrowUpRight size={13} aria-hidden="true" />
            </a>
            <a
              href="/api/v1/platform/status-page?mode=error"
              target="_blank"
              rel="noreferrer"
              className="sv-ui-text-link"
            >
              Preview error page <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          </div>
          <div className="sv-ui-form-footer-actions">
            {saved ? (
              <span role="status" className="sv-ui-description mono">
                Saved
              </span>
            ) : null}
            <button type="submit" className="button button-primary" disabled={save.isPending}>
              {save.isPending ? "Saving..." : t("common.save", "Save")}
            </button>
          </div>
        </div>
      </form>
    </SettingsSection>
  );
}
