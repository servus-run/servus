import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Pencil, Plus, RotateCw, Trash2 } from "lucide-react";
import type { AlertChannelSummary, AlertChannelType, AlertDelivery, AlertMetric, AlertRule } from "../shared/alerts.js";
import { api } from "./api.js";
import { FeatureError, FeatureLoading } from "./feature-ui.js";
import {
  CheckboxTile,
  ConfirmDialog,
  EmptyState,
  Field,
  FieldGrid,
  InlineActions,
  PasswordInput,
  Select,
  SettingsSection,
  SettingsSubpanel,
  StatusPill,
  Switch,
  TextInput,
} from "./ui/index.js";

interface AlertChannelTestResult {
  ok: boolean;
  status: "sent" | "failed";
  httpStatus: number | null;
  timestamp: string;
  error: string | null;
  attempts: number;
}

type AlertChannelItem = AlertChannelSummary & {
  lastTestResult?: AlertChannelTestResult | null;
};

type PendingDelete = { kind: "channel" | "rule"; id: string; name: string };

export function AlertsSettings() {
  const id = useId();
  const client = useQueryClient();

  const [editingChannelId, setEditingChannelId] = useState<string | null>(null);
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
  const [testResults, setTestResults] = useState<Record<string, AlertChannelTestResult>>({});
  const [testingChannelId, setTestingChannelId] = useState<string | null>(null);

  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [ruleName, setRuleName] = useState("");
  const [metric, setMetric] = useState<AlertMetric>("host_disk_percent");
  const [selectedServiceId, setSelectedServiceId] = useState("");
  const [threshold, setThreshold] = useState(85);
  const [cooldownMinutes, setCooldownMinutes] = useState(15);
  const [selectedChannelIds, setSelectedChannelIds] = useState<string[]>([]);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);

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
    queryFn: ({ signal }) => api<{ channels?: AlertChannelItem[] }>("/alerts/channels", { signal }),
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

  const resetChannelForm = () => {
    setEditingChannelId(null);
    setChannelName("");
    setUrl("");
    setSecret("");
    setBotToken("");
    setChatId("");
    setSmtpHost("");
    setSmtpPort(587);
    setSmtpFrom("");
    setSmtpTo("");
    setSmtpUser("");
    setSmtpPass("");
  };

  const resetRuleForm = () => {
    setEditingRuleId(null);
    setRuleName("");
    setMetric("host_disk_percent");
    setSelectedServiceId("");
    setThreshold(85);
    setCooldownMinutes(15);
    setSelectedChannelIds([]);
  };

  const saveChannel = useMutation({
    mutationFn: () => {
      if (editingChannelId) {
        const body: Record<string, unknown> = {
          ...(channelName.trim() ? { name: channelName.trim() } : {}),
        };
        if (channelType === "webhook") {
          if (url.trim()) body.url = url.trim();
          if (secret.trim()) body.secret = secret;
        } else if (channelType === "discord" || channelType === "slack") {
          if (url.trim()) body.webhookUrl = url.trim();
        } else if (channelType === "telegram") {
          if (botToken.trim()) body.botToken = botToken;
          if (chatId.trim()) body.chatId = chatId.trim();
        } else {
          if (smtpHost.trim()) body.host = smtpHost.trim();
          if (smtpPort) {
            body.port = smtpPort;
            body.secure = smtpPort === 465;
          }
          if (smtpFrom.trim()) body.from = smtpFrom.trim();
          if (smtpTo.trim()) body.to = smtpTo.trim();
          if (smtpUser.trim()) body.username = smtpUser.trim();
          if (smtpPass) body.password = smtpPass;
        }
        return api<{ channel: AlertChannelItem }>(`/alerts/channels/${editingChannelId}`, { method: "PATCH", body });
      }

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
      return api<{ channel: AlertChannelItem }>("/alerts/channels", { method: "POST", body });
    },
    onSuccess: () => {
      resetChannelForm();
      refresh();
    },
  });

  const deleteChannel = useMutation({
    mutationFn: (channelId: string) => api(`/alerts/channels/${channelId}`, { method: "DELETE" }),
    onSuccess: (_result, channelId) => {
      if (editingChannelId === channelId) resetChannelForm();
      setSelectedChannelIds((prev) => prev.filter((item) => item !== channelId));
      setPendingDelete(null);
      refresh();
    },
  });

  const testChannel = useMutation({
    mutationFn: (channelId: string) => {
      setTestingChannelId(channelId);
      return api<{ delivery: AlertDelivery; lastTestResult: AlertChannelTestResult }>(`/alerts/channels/${channelId}/test`, {
        method: "POST",
        body: {},
      });
    },
    onSuccess: (result, channelId) => {
      const outcome: AlertChannelTestResult = result.lastTestResult ?? {
        ok: result.delivery.status === "sent",
        status: result.delivery.status === "sent" ? "sent" : "failed",
        httpStatus: null,
        timestamp: result.delivery.createdAt,
        error: result.delivery.error ?? null,
        attempts: result.delivery.attempts,
      };
      setTestResults((prev) => ({ ...prev, [channelId]: outcome }));
      refresh();
    },
    onSettled: () => {
      setTestingChannelId(null);
    },
  });

  const isEventMetric = metric === "app_deploy_failed" || metric === "compose_deploy_failed" || metric === "service_down";
  const saveRule = useMutation({
    mutationFn: () => {
      const payload = {
        name: ruleName,
        metric,
        serviceId: needsService ? selectedServiceId : null,
        threshold: isEventMetric ? 1 : threshold,
        cooldownMinutes,
        maxPerHour: 4,
        channelIds: selectedChannelIds,
      };
      if (editingRuleId) {
        return api<{ rule: AlertRule }>(`/alerts/rules/${editingRuleId}`, { method: "PATCH", body: payload });
      }
      return api<{ rule: AlertRule }>("/alerts/rules", { method: "POST", body: payload });
    },
    onSuccess: () => {
      resetRuleForm();
      refresh();
    },
  });

  const toggleRule = useMutation({
    mutationFn: ({ ruleId, enabled }: { ruleId: string; enabled: boolean }) =>
      api<{ rule: AlertRule }>(`/alerts/rules/${ruleId}`, { method: "PATCH", body: { enabled } }),
    onSuccess: refresh,
  });

  const deleteRule = useMutation({
    mutationFn: (ruleId: string) => api(`/alerts/rules/${ruleId}`, { method: "DELETE" }),
    onSuccess: (_result, ruleId) => {
      if (editingRuleId === ruleId) resetRuleForm();
      setPendingDelete(null);
      refresh();
    },
  });

  const toggleChannelSelection = (channelId: string, checked: boolean) => {
    setSelectedChannelIds((prev) => {
      if (checked) return prev.includes(channelId) ? prev : [...prev, channelId];
      return prev.filter((item) => item !== channelId);
    });
  };

  const startEditChannel = (ch: AlertChannelItem) => {
    setEditingChannelId(ch.id);
    setChannelType(ch.type);
    setChannelName(ch.name);
    setUrl("");
    setSecret("");
    setBotToken("");
    setChatId("");
    setSmtpHost("");
    setSmtpPort(587);
    setSmtpFrom("");
    setSmtpTo("");
    setSmtpUser("");
    setSmtpPass("");
  };

  const startEditRule = (rule: AlertRule) => {
    setEditingRuleId(rule.id);
    setRuleName(rule.name);
    setMetric(rule.metric);
    setSelectedServiceId(rule.serviceId ?? "");
    setThreshold(rule.threshold);
    setCooldownMinutes(rule.cooldownMinutes);
    setSelectedChannelIds(rule.channelIds);
  };

  const isLoading = channelsQuery.isPending || rulesQuery.isPending;
  const loadError = channelsQuery.error || rulesQuery.error;
  const hasChannelArray = Array.isArray(channelsQuery.data?.channels);
  const hasRuleArray = Array.isArray(rulesQuery.data?.rules);
  const channels = hasChannelArray ? channelsQuery.data!.channels! : [];
  const rules = hasRuleArray ? rulesQuery.data!.rules! : [];
  const deliveries = Array.isArray(historyQuery.data?.deliveries) ? historyQuery.data.deliveries : [];
  const channelNameById = new Map(channels.map((ch) => [ch.id, ch.name]));
  const activeRuleCount = rules.filter((r) => r.enabled).length;

  return (
    <SettingsSection
      id="alerts-settings"
      ariaLabel="Alerts and notifications"
      title="Alerts & notifications"
      description="Configure notification channels and threshold rules with deduplication and hourly rate limiting. Channel secrets are encrypted at rest."
      icon={<Bell size={16} aria-hidden="true" />}
      actions={
        hasChannelArray ? (
          <StatusPill tone={activeRuleCount > 0 ? "accent" : "neutral"}>
            {channels.length} channels · {rules.length} rules
          </StatusPill>
        ) : undefined
      }
    >
      {isLoading ? (
        <FeatureLoading label="Loading alert channels and rules..." />
      ) : loadError || !hasChannelArray || !hasRuleArray ? (
        <SettingsSubpanel>
          <div className="sv-settings-form" style={{ gap: 12 }}>
            <FeatureError error={loadError ?? new Error("Unable to load alerts configuration.")} />
            <InlineActions>
              <button
                type="button"
                className="button button-small"
                onClick={() => {
                  void channelsQuery.refetch();
                  void rulesQuery.refetch();
                  void historyQuery.refetch();
                }}
              >
                <RotateCw size={14} aria-hidden="true" /> Retry
              </button>
            </InlineActions>
          </div>
        </SettingsSubpanel>
      ) : (
        <div className="sv-settings-form" style={{ gap: 20 }}>
          <div className="sv-settings-subsection">
            <div className="sv-settings-subsection-head">
              <h4>Notification channels</h4>
              <span className="sv-ui-description">{channels.length} configured</span>
            </div>

            {channels.length ? (
              <ul className="settings-list">
                {channels.map((ch) => {
                  const testResult = testResults[ch.id] ?? ch.lastTestResult ?? null;
                  return (
                    <li key={ch.id} className="settings-list-item">
                      <div className="settings-list-copy">
                        <strong>{ch.name}</strong>
                        <span className="mono">
                          {ch.type} · {ch.targetSummary}
                        </span>
                        {testResult ? (
                          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 4 }}>
                            <StatusPill tone={testResult.ok ? "success" : "danger"}>
                              {testResult.ok ? "Test sent" : "Test failed"}
                            </StatusPill>
                            <span className="mono" style={{ fontSize: 12 }}>
                              {testResult.httpStatus !== null ? `HTTP ${testResult.httpStatus} · ` : ""}
                              {new Date(testResult.timestamp).toLocaleString()}
                              {testResult.error ? ` - ${testResult.error}` : ""}
                            </span>
                          </div>
                        ) : null}
                      </div>
                      <div className="settings-list-actions">
                        <button
                          className="button button-small"
                          type="button"
                          disabled={testChannel.isPending && testingChannelId === ch.id}
                          onClick={() => testChannel.mutate(ch.id)}
                        >
                          {testChannel.isPending && testingChannelId === ch.id ? "Testing..." : "Test"}
                        </button>
                        <button
                          className="button button-small"
                          type="button"
                          aria-label={`Edit channel ${ch.name}`}
                          onClick={() => startEditChannel(ch)}
                        >
                          <Pencil size={14} aria-hidden="true" /> Edit
                        </button>
                        <button
                          className="button button-small button-danger"
                          type="button"
                          aria-label={`Delete channel ${ch.name}`}
                          onClick={() => setPendingDelete({ kind: "channel", id: ch.id, name: ch.name })}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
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
                  saveChannel.mutate();
                }}
              >
                {editingChannelId ? (
                  <p className="sv-ui-description" style={{ margin: 0 }}>
                    Editing channel ({channelType}). Leave secret or endpoint fields blank to keep existing stored values.
                  </p>
                ) : null}

                <FieldGrid columns={2}>
                  <Field htmlFor={`${id}-ch-name`} label="Channel name" required={!editingChannelId}>
                    <TextInput
                      id={`${id}-ch-name`}
                      required={!editingChannelId}
                      maxLength={80}
                      value={channelName}
                      onChange={(e) => setChannelName(e.target.value)}
                      placeholder="Ops webhook"
                    />
                  </Field>
                  <Field htmlFor={`${id}-ch-type`} label="Type">
                    <Select
                      id={`${id}-ch-type`}
                      disabled={Boolean(editingChannelId)}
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
                    <Field
                      htmlFor={`${id}-ch-url`}
                      label={editingChannelId ? "HTTPS endpoint URL (leave blank to keep)" : "HTTPS endpoint URL"}
                      required={!editingChannelId}
                    >
                      <TextInput
                        id={`${id}-ch-url`}
                        mono
                        type="url"
                        required={!editingChannelId}
                        value={url}
                        onChange={(e) => setUrl(e.target.value)}
                        placeholder={editingChannelId ? "Leave blank to keep saved endpoint" : "https://hooks.example.com/..."}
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
                          placeholder={editingChannelId ? "Leave blank to keep saved secret" : undefined}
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
                    <Field
                      htmlFor={`${id}-tg-token`}
                      label={editingChannelId ? "Bot token (leave blank to keep)" : "Bot token"}
                      required={!editingChannelId}
                    >
                      <PasswordInput
                        id={`${id}-tg-token`}
                        required={!editingChannelId}
                        value={botToken}
                        onChange={(e) => setBotToken(e.target.value)}
                        placeholder={editingChannelId ? "Leave blank to keep saved token" : undefined}
                        autoComplete="new-password"
                        toggleLabelShow="Show bot token"
                        toggleLabelHide="Hide bot token"
                      />
                    </Field>
                    <Field
                      htmlFor={`${id}-tg-chat`}
                      label={editingChannelId ? "Chat ID (leave blank to keep)" : "Chat ID"}
                      required={!editingChannelId}
                    >
                      <TextInput
                        id={`${id}-tg-chat`}
                        mono
                        required={!editingChannelId}
                        value={chatId}
                        onChange={(e) => setChatId(e.target.value)}
                        placeholder="-1001234567890"
                      />
                    </Field>
                  </FieldGrid>
                ) : null}

                {channelType === "smtp" ? (
                  <FieldGrid columns={2}>
                    <Field
                      htmlFor={`${id}-smtp-host`}
                      label={editingChannelId ? "SMTP host (leave blank to keep)" : "SMTP host"}
                      required={!editingChannelId}
                    >
                      <TextInput
                        id={`${id}-smtp-host`}
                        mono
                        required={!editingChannelId}
                        value={smtpHost}
                        onChange={(e) => setSmtpHost(e.target.value)}
                        placeholder="smtp.example.com"
                        autoCapitalize="none"
                        spellCheck={false}
                      />
                    </Field>
                    <Field htmlFor={`${id}-smtp-port`} label="Port" required={!editingChannelId}>
                      <TextInput
                        id={`${id}-smtp-port`}
                        mono
                        type="number"
                        min={1}
                        max={65535}
                        required={!editingChannelId}
                        value={smtpPort}
                        onChange={(e) => setSmtpPort(Number(e.target.value))}
                      />
                    </Field>
                    <Field htmlFor={`${id}-smtp-from`} label="From" required={!editingChannelId}>
                      <TextInput
                        id={`${id}-smtp-from`}
                        type="email"
                        required={!editingChannelId}
                        value={smtpFrom}
                        onChange={(e) => setSmtpFrom(e.target.value)}
                      />
                    </Field>
                    <Field htmlFor={`${id}-smtp-to`} label="To" required={!editingChannelId}>
                      <TextInput
                        id={`${id}-smtp-to`}
                        type="email"
                        required={!editingChannelId}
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

                <FeatureError error={saveChannel.error || testChannel.error || deleteChannel.error} />
                <InlineActions>
                  <button className="button button-primary button-small" type="submit" disabled={saveChannel.isPending}>
                    <Plus size={14} aria-hidden="true" /> {editingChannelId ? "Save channel" : "Add channel"}
                  </button>
                  {editingChannelId ? (
                    <button className="button button-small" type="button" onClick={resetChannelForm}>
                      Cancel
                    </button>
                  ) : null}
                </InlineActions>
              </form>
            </SettingsSubpanel>
          </div>

          <div className="sv-settings-subsection">
            <div className="sv-settings-subsection-head">
              <h4>Alert rules</h4>
              <span className="sv-ui-description">{activeRuleCount} active</span>
            </div>

            {rules.length ? (
              <ul className="settings-list">
                {rules.map((rule) => {
                  const targetNames = rule.channelIds.map((channelId) => channelNameById.get(channelId) ?? channelId);
                  return (
                    <li key={rule.id} className="settings-list-item">
                      <div className="settings-list-copy">
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <strong>{rule.name}</strong>
                          <StatusPill tone={rule.enabled ? "success" : "neutral"}>
                            {rule.enabled ? "Active" : "Muted"}
                          </StatusPill>
                        </div>
                        <span className="mono">
                          {rule.metric === "app_deploy_failed"
                            ? "On App deploy failure"
                            : rule.metric === "compose_deploy_failed"
                              ? "On Compose deploy failure"
                              : rule.metric === "service_down"
                                ? "On service down"
                                : `${rule.metric} >= ${rule.threshold}%`}{" "}
                          · cooldown {rule.cooldownMinutes}m · {targetNames.length ? targetNames.join(", ") : "no channels"}
                        </span>
                      </div>
                      <div className="settings-list-actions">
                        <Switch
                          checked={rule.enabled}
                          disabled={toggleRule.isPending}
                          aria-label={rule.enabled ? `Mute rule ${rule.name}` : `Enable rule ${rule.name}`}
                          onChange={(e) => toggleRule.mutate({ ruleId: rule.id, enabled: e.target.checked })}
                        />
                        <button
                          className="button button-small"
                          type="button"
                          aria-label={`Edit rule ${rule.name}`}
                          onClick={() => startEditRule(rule)}
                        >
                          <Pencil size={14} aria-hidden="true" /> Edit
                        </button>
                        <button
                          className="button button-small button-danger"
                          type="button"
                          aria-label={`Delete rule ${rule.name}`}
                          onClick={() => setPendingDelete({ kind: "rule", id: rule.id, name: rule.name })}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  );
                })}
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
                    saveRule.mutate();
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
                  </FieldGrid>

                  <Field
                    label="Target channels"
                    required
                    description="Select one or more channels to receive matching alerts."
                  >
                    <div
                      style={{
                        display: "grid",
                        gap: 8,
                        gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                      }}
                    >
                      {channels.map((ch) => (
                        <CheckboxTile
                          key={ch.id}
                          checked={selectedChannelIds.includes(ch.id)}
                          onChange={(checked) => toggleChannelSelection(ch.id, checked)}
                          label={ch.name}
                          description={`${ch.type} · ${ch.targetSummary}`}
                        />
                      ))}
                    </div>
                  </Field>

                  <FeatureError error={saveRule.error || toggleRule.error || deleteRule.error} />
                  <InlineActions>
                    <button
                      className="button button-primary button-small"
                      type="submit"
                      disabled={saveRule.isPending || selectedChannelIds.length === 0 || (needsService && !selectedServiceId)}
                    >
                      <Plus size={14} aria-hidden="true" /> {editingRuleId ? "Save rule" : "Add alert rule"}
                    </button>
                    {editingRuleId ? (
                      <button className="button button-small" type="button" onClick={resetRuleForm}>
                        Cancel
                      </button>
                    ) : null}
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
                        [{d.status}] {d.ruleName} -&gt; {d.channelName}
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
      )}

      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title={pendingDelete?.kind === "channel" ? "Delete notification channel" : "Delete alert rule"}
        description={
          pendingDelete
            ? pendingDelete.kind === "channel"
              ? `Remove channel "${pendingDelete.name}"? Rules using only this channel will stop delivering to it.`
              : `Delete alert rule "${pendingDelete.name}"? You will no longer receive alerts from this rule.`
            : ""
        }
        confirmLabel={pendingDelete?.kind === "channel" ? "Delete channel" : "Delete rule"}
        variant="danger"
        busy={deleteChannel.isPending || deleteRule.isPending}
        onConfirm={() => {
          if (!pendingDelete) return;
          if (pendingDelete.kind === "channel") deleteChannel.mutate(pendingDelete.id);
          else deleteRule.mutate(pendingDelete.id);
        }}
        onClose={() => setPendingDelete(null)}
      />
    </SettingsSection>
  );
}
