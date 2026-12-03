import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Plus, Trash2 } from "lucide-react";
import type { AlertChannelSummary, AlertChannelType, AlertDelivery, AlertMetric, AlertRule } from "../shared/alerts.js";
import { api } from "./api.js";
import { FeatureError } from "./feature-ui.js";
import {
  EmptyState,
  Field,
  FieldGrid,
  InlineActions,
  PasswordInput,
  Select,
  SettingsSection,
  SettingsSubpanel,
  StatusPill,
  TextInput,
} from "./ui/index.js";

export function AlertsSettings() {
  const id = useId();
  const client = useQueryClient();
  const [channelType, setChannelType] = useState<AlertChannelType>("webhook");
  const [channelName, setChannelName] = useState("");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [botToken, setBotToken] = useState("");
  const [chatId, setChatId] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpFrom, setSmtpFrom] = useState("");
  const [smtpTo, setSmtpTo] = useState("");
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpPass, setSmtpPass] = useState("");

  const [ruleName, setRuleName] = useState("");
  const [metric, setMetric] = useState<AlertMetric>("host_disk_percent");
  const [selectedServiceId, setSelectedServiceId] = useState("");
  const [threshold, setThreshold] = useState(85);
  const [cooldownMinutes, setCooldownMinutes] = useState(15);
  const [selectedChannelId, setSelectedChannelId] = useState("");

  const needsService = metric.startsWith("service_");
  const workloadsQuery = useQuery({
    queryKey: ["alerts-service-targets"],
    queryFn: ({ signal }) =>
      api<{
        projects: Array<{ id: string; name: string; workloads: Array<{ id: string; kind: "service" | "compose"; name: string }> }>;
      }>("/monitor/workloads", { signal }),
    enabled: needsService,
    staleTime: 30_000,
    retry: false,
  });

  const serviceOptions = (workloadsQuery.data?.projects ?? []).flatMap((p) =>
    p.workloads
      .filter((w) => w.kind === "service")
      .map((w) => ({ id: w.id, label: `${p.name} / ${w.name}` })),
  );

  const channelsQuery = useQuery({
    queryKey: ["alert-channels"],
    queryFn: ({ signal }) => api<{ channels?: AlertChannelSummary[] }>("/alerts/channels", { signal }),
    retry: false,
  });
  const rulesQuery = useQuery({
    queryKey: ["alert-rules"],
    queryFn: ({ signal }) => api<{ rules?: AlertRule[] }>("/alerts/rules", { signal }),
    retry: false,
  });
  const historyQuery = useQuery({
    queryKey: ["alert-history"],
    queryFn: ({ signal }) => api<{ deliveries?: AlertDelivery[] }>("/alerts/history?limit=20", { signal }),
    retry: false,
  });

  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["alert-channels"] });
    void client.invalidateQueries({ queryKey: ["alert-rules"] });
    void client.invalidateQueries({ queryKey: ["alert-history"] });
  };

  const createChannel = useMutation({
    mutationFn: () => {
      const body =
        channelType === "webhook"
          ? { type: "webhook", name: channelName, url, ...(secret ? { secret } : {}) }
          : channelType === "discord" || channelType === "slack"
            ? { type: channelType, name: channelName, webhookUrl: url }
            : channelType === "telegram"
              ? { type: "telegram", name: channelName, botToken, chatId }
              : {
                  type: "smtp",
                  name: channelName,
                  host: smtpHost,
                  port: smtpPort,
                  secure: smtpPort === 465,
                  from: smtpFrom,
                  to: smtpTo,
                  ...(smtpUser ? { username: smtpUser } : {}),
                  ...(smtpPass ? { password: smtpPass } : {}),
                };
      return api("/alerts/channels", { method: "POST", body });
    },
    onSuccess: () => {
      setChannelName("");
      setUrl("");
      setSecret("");
      setBotToken("");
      setChatId("");
      setSmtpPass("");
      refresh();
    },
  });

  const deleteChannel = useMutation({
    mutationFn: (channelId: string) => api(`/alerts/channels/${channelId}`, { method: "DELETE" }),
    onSuccess: refresh,
  });

  const testChannel = useMutation({
    mutationFn: (channelId: string) =>
      api<{ delivery: AlertDelivery }>(`/alerts/channels/${channelId}/test`, { method: "POST", body: {} }),
    onSuccess: refresh,
  });

  const isEventMetric = metric === "app_deploy_failed" || metric === "compose_deploy_failed" || metric === "service_down";
  const createRule = useMutation({
    mutationFn: () =>
      api("/alerts/rules", {
        method: "POST",
        body: {
          name: ruleName,
          metric,
          serviceId: needsService ? selectedServiceId : null,
          threshold: isEventMetric ? 1 : threshold,
          cooldownMinutes,
          maxPerHour: 4,
          channelIds: [selectedChannelId],
        },
      }),
    onSuccess: () => {
      setRuleName("");
      refresh();
    },
  });

  const deleteRule = useMutation({
    mutationFn: (ruleId: string) => api(`/alerts/rules/${ruleId}`, { method: "DELETE" }),
    onSuccess: refresh,
  });

  if (!Array.isArray(channelsQuery.data?.channels)) return null;
  const channels = channelsQuery.data.channels;
  const rules = Array.isArray(rulesQuery.data?.rules) ? rulesQuery.data.rules : [];
  const deliveries = Array.isArray(historyQuery.data?.deliveries) ? historyQuery.data.deliveries : [];

  return (
    <SettingsSection
      id="alerts-settings"
      ariaLabel="Alerts and notifications"
      title="Alerts & notifications"
      description="Configure notification channels and threshold rules with deduplication and hourly rate limiting. Channel secrets are encrypted at rest."
      icon={<Bell size={16} aria-hidden="true" />}
      actions={
        <StatusPill tone={rules.length > 0 ? "accent" : "neutral"}>
          {channels.length} channels · {rules.length} rules
        </StatusPill>
      }
    >
      <div className="sv-settings-form" style={{ gap: 20 }}>
        <div className="sv-settings-subsection">
          <div className="sv-settings-subsection-head">
            <h4>Notification channels</h4>
            <span className="sv-ui-description">{channels.length} configured</span>
          </div>

          {channels.length ? (
            <ul className="settings-list">
              {channels.map((ch) => (
                <li key={ch.id} className="settings-list-item">
                  <div className="settings-list-copy">
                    <strong>{ch.name}</strong>
                    <span className="mono">
                      {ch.type} · {ch.targetSummary}
                    </span>
                  </div>
                  <div className="settings-list-actions">
                    <button
                      className="button button-small"
                      type="button"
                      disabled={testChannel.isPending}
                      onClick={() => testChannel.mutate(ch.id)}
                    >
                      Test
                    </button>
                    <button
                      className="button button-small"
                      type="button"
                      aria-label={`Delete channel ${ch.name}`}
                      onClick={() => deleteChannel.mutate(ch.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              icon={<Bell size={18} />}
              title="No notification channels yet"
              description="Add a signed webhook, Discord, Slack, Telegram, or SMTP target below."
            />
          )}

          <SettingsSubpanel>
            <form
              className="sv-settings-form"
              onSubmit={(event) => {
                event.preventDefault();
                createChannel.mutate();
              }}
            >
              <FieldGrid columns={2}>
                <Field htmlFor={`${id}-ch-name`} label="Channel name" required>
                  <TextInput
                    id={`${id}-ch-name`}
                    required
                    maxLength={80}
                    value={channelName}
                    onChange={(e) => setChannelName(e.target.value)}
                    placeholder="Ops webhook"
                  />
                </Field>
                <Field htmlFor={`${id}-ch-type`} label="Type">
                  <Select
                    id={`${id}-ch-type`}
                    value={channelType}
                    onChange={(e) => setChannelType(e.target.value as AlertChannelType)}
                    options={[
                      { value: "webhook", label: "Signed webhook" },
                      { value: "discord", label: "Discord" },
                      { value: "slack", label: "Slack" },
                      { value: "telegram", label: "Telegram" },
                      { value: "smtp", label: "SMTP email" },
                    ]}
                  />
                </Field>
              </FieldGrid>

              {channelType === "webhook" || channelType === "discord" || channelType === "slack" ? (
                <FieldGrid columns={channelType === "webhook" ? 2 : 1}>
                  <Field htmlFor={`${id}-ch-url`} label="HTTPS endpoint URL" required>
                    <TextInput
                      id={`${id}-ch-url`}
                      mono
                      type="url"
                      required
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                      placeholder="https://hooks.example.com/..."
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  </Field>
                  {channelType === "webhook" ? (
                    <Field htmlFor={`${id}-ch-secret`} label="Signing secret (optional, HMAC-SHA256)">
                      <PasswordInput
                        id={`${id}-ch-secret`}
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                        autoComplete="new-password"
                        toggleLabelShow="Show signing secret"
                        toggleLabelHide="Hide signing secret"
                      />
                    </Field>
                  ) : null}
                </FieldGrid>
              ) : null}

              {channelType === "telegram" ? (
                <FieldGrid columns={2}>
                  <Field htmlFor={`${id}-tg-token`} label="Bot token" required>
                    <PasswordInput
                      id={`${id}-tg-token`}
                      required
                      value={botToken}
                      onChange={(e) => setBotToken(e.target.value)}
                      autoComplete="new-password"
                      toggleLabelShow="Show bot token"
                      toggleLabelHide="Hide bot token"
                    />
                  </Field>
                  <Field htmlFor={`${id}-tg-chat`} label="Chat ID" required>
                    <TextInput
                      id={`${id}-tg-chat`}
                      mono
                      required
                      value={chatId}
                      onChange={(e) => setChatId(e.target.value)}
                      placeholder="-1001234567890"
                    />
                  </Field>
                </FieldGrid>
              ) : null}

              {channelType === "smtp" ? (
                <FieldGrid columns={2}>
                  <Field htmlFor={`${id}-smtp-host`} label="SMTP host" required>
                    <TextInput
                      id={`${id}-smtp-host`}
                      mono
                      required
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.example.com"
                      autoCapitalize="none"
                      spellCheck={false}
                    />
                  </Field>
                  <Field htmlFor={`${id}-smtp-port`} label="Port" required>
                    <TextInput
                      id={`${id}-smtp-port`}
                      mono
                      type="number"
                      min={1}
                      max={65535}
                      required
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(Number(e.target.value))}
                    />
                  </Field>
                  <Field htmlFor={`${id}-smtp-from`} label="From" required>
                    <TextInput
                      id={`${id}-smtp-from`}
                      type="email"
                      required
                      value={smtpFrom}
                      onChange={(e) => setSmtpFrom(e.target.value)}
                    />
                  </Field>
                  <Field htmlFor={`${id}-smtp-to`} label="To" required>
                    <TextInput
                      id={`${id}-smtp-to`}
                      type="email"
                      required
                      value={smtpTo}
                      onChange={(e) => setSmtpTo(e.target.value)}
                    />
                  </Field>
                  <Field htmlFor={`${id}-smtp-user`} label="Username (optional)">
                    <TextInput
                      id={`${id}-smtp-user`}
                      value={smtpUser}
                      onChange={(e) => setSmtpUser(e.target.value)}
                      autoComplete="username"
                    />
                  </Field>
                  <Field htmlFor={`${id}-smtp-pass`} label="Password (optional)">
                    <PasswordInput
                      id={`${id}-smtp-pass`}
                      value={smtpPass}
                      onChange={(e) => setSmtpPass(e.target.value)}
                      autoComplete="new-password"
                    />
                  </Field>
                </FieldGrid>
              ) : null}

              <FeatureError error={createChannel.error || testChannel.error || deleteChannel.error} />
              <InlineActions>
                <button className="button button-primary button-small" type="submit" disabled={createChannel.isPending}>
                  <Plus size={14} aria-hidden="true" /> Add channel
                </button>
              </InlineActions>
            </form>
          </SettingsSubpanel>
        </div>

        <div className="sv-settings-subsection">
          <div className="sv-settings-subsection-head">
            <h4>Alert rules</h4>
            <span className="sv-ui-description">{rules.length} active</span>
          </div>

          {rules.length ? (
            <ul className="settings-list">
              {rules.map((rule) => (
                <li key={rule.id} className="settings-list-item">
                  <div className="settings-list-copy">
                    <strong>{rule.name}</strong>
                    <span className="mono">
                      {rule.metric === "app_deploy_failed"
                        ? "On App deploy failure"
                        : rule.metric === "compose_deploy_failed"
                          ? "On Compose deploy failure"
                          : rule.metric === "service_down"
                            ? "On service down"
                            : `${rule.metric} >= ${rule.threshold}%`}{" "}
                      · cooldown {rule.cooldownMinutes}m
                    </span>
                  </div>
                  <div className="settings-list-actions">
                    <button
                      className="button button-small"
                      type="button"
                      aria-label={`Delete rule ${rule.name}`}
                      onClick={() => deleteRule.mutate(rule.id)}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="sv-ui-description">
              No alert rules configured. Add a notification channel first to create threshold or deployment failure alerts.
            </p>
          )}

          {channels.length ? (
            <SettingsSubpanel>
              <form
                className="sv-settings-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  createRule.mutate();
                }}
              >
                <FieldGrid columns={2}>
                  <Field htmlFor={`${id}-rule-name`} label="Rule name" required>
                    <TextInput
                      id={`${id}-rule-name`}
                      required
                      value={ruleName}
                      onChange={(e) => setRuleName(e.target.value)}
                      placeholder="Deploy failure or high disk usage"
                    />
                  </Field>
                  <Field htmlFor={`${id}-rule-metric`} label="Event / Metric">
                    <Select
                      id={`${id}-rule-metric`}
                      value={metric}
                      onChange={(e) => setMetric(e.target.value as AlertMetric)}
                      options={[
                        { value: "host_disk_percent", label: "Host disk used (%)" },
                        { value: "host_memory_percent", label: "Host memory used (%)" },
                        { value: "app_deploy_failed", label: "App deployment failed" },
                        { value: "compose_deploy_failed", label: "Compose deployment failed" },
                        { value: "service_down", label: "Service down" },
                        { value: "service_cpu_percent", label: "Service CPU used (%)" },
                        { value: "service_memory_percent", label: "Service memory used (%)" },
                      ]}
                    />
                  </Field>
                  {needsService ? (
                    <Field htmlFor={`${id}-rule-service`} label="Target service" required>
                      <Select
                        id={`${id}-rule-service`}
                        required
                        value={selectedServiceId}
                        onChange={(e) => setSelectedServiceId(e.target.value)}
                      >
                        <option value="">{workloadsQuery.isPending ? "Loading services..." : "Select service"}</option>
                        {serviceOptions.map((svc) => (
                          <option key={svc.id} value={svc.id}>
                            {svc.label}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  ) : null}
                  {!isEventMetric ? (
                    <Field htmlFor={`${id}-rule-threshold`} label="Threshold (%)" required>
                      <TextInput
                        id={`${id}-rule-threshold`}
                        mono
                        type="number"
                        min={1}
                        max={100}
                        required
                        value={threshold}
                        onChange={(e) => setThreshold(Number(e.target.value))}
                      />
                    </Field>
                  ) : null}
                  <Field htmlFor={`${id}-rule-cooldown`} label="Cooldown (minutes)" required>
                    <TextInput
                      id={`${id}-rule-cooldown`}
                      mono
                      type="number"
                      min={1}
                      max={1440}
                      required
                      value={cooldownMinutes}
                      onChange={(e) => setCooldownMinutes(Number(e.target.value))}
                    />
                  </Field>
                  <Field htmlFor={`${id}-rule-channel`} label="Target channel" required>
                    <Select
                      id={`${id}-rule-channel`}
                      required
                      value={selectedChannelId}
                      onChange={(e) => setSelectedChannelId(e.target.value)}
                    >
                      <option value="">Select channel</option>
                      {channels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          {ch.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </FieldGrid>

                <FeatureError error={createRule.error || deleteRule.error} />
                <InlineActions>
                  <button
                    className="button button-primary button-small"
                    type="submit"
                    disabled={createRule.isPending || !selectedChannelId || (needsService && !selectedServiceId)}
                  >
                    <Plus size={14} aria-hidden="true" /> Add alert rule
                  </button>
                </InlineActions>
              </form>
            </SettingsSubpanel>
          ) : null}
        </div>

        {deliveries.length ? (
          <details className="sv-ui-subpanel">
            <summary style={{ cursor: "pointer", fontWeight: 600, fontSize: 13 }}>
              Recent deliveries ({deliveries.length})
            </summary>
            <div className="host-events-list">
              {deliveries.map((d) => (
                <div key={d.id} className="detail-row">
                  <span>
                    <strong className="mono">
                      [{d.status}] {d.ruleName} → {d.channelName}
                    </strong>
                    <small className="host-event-meta">{d.message}</small>
                  </span>
                  <span className="host-event-time mono">{new Date(d.createdAt).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </details>
        ) : null}
      </div>
    </SettingsSection>
  );
}
