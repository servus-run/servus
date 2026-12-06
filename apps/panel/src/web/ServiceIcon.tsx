import type { CSSProperties } from "react";
import { Box, Database } from "lucide-react";
import {
  siAngular,
  siApache,
  siApachecassandra,
  siApachekafka,
  siAppwrite,
  siAstro,
  siAuthentik,
  siBaserow,
  siBitwarden,
  siBookstack,
  siBun,
  siCaddy,
  siCaldotcom,
  siCelery,
  siClickhouse,
  siCloudflare,
  siCockroachlabs,
  siDeno,
  siDirectus,
  siDiscourse,
  siDjango,
  siDocker,
  siDotnet,
  siDuckdb,
  siElasticsearch,
  siElixir,
  siEnvoyproxy,
  siExpress,
  siFastapi,
  siFastify,
  siFirebase,
  siFlask,
  siForgejo,
  siGhost,
  siGitea,
  siGithub,
  siGitlab,
  siGo,
  siGrafana,
  siGraphql,
  siHaproxy,
  siHasura,
  siHomeassistant,
  siHuggingface,
  siImmich,
  siInfluxdb,
  siJellyfin,
  siJupyter,
  siKeycloak,
  siKubernetes,
  siLaravel,
  siListmonk,
  siMariadb,
  siMatomo,
  siMatrix,
  siMattermost,
  siMedusa,
  siMeilisearch,
  siMetabase,
  siMilvus,
  siMinio,
  siMongodb,
  siMysql,
  siN8n,
  siNatsdotio,
  siNeo4j,
  siNestjs,
  siNextcloud,
  siNextdotjs,
  siNginx,
  siNodedotjs,
  siNuxt,
  siOllama,
  siOpenjdk,
  siOpensearch,
  siOutline,
  siPaperlessngx,
  siPayloadcms,
  siPhp,
  siPlausibleanalytics,
  siPlex,
  siPocketbase,
  siPortainer,
  siPostgresql,
  siPosthog,
  siPrisma,
  siPrometheus,
  siPuppeteer,
  siPython,
  siQdrant,
  siRabbitmq,
  siReact,
  siRedis,
  siRemix,
  siResend,
  siRuby,
  siRubyonrails,
  siRust,
  siSanity,
  siSelenium,
  siSentry,
  siShopify,
  siSpringboot,
  siSqlite,
  siStrapi,
  siStripe,
  siSupabase,
  siSvelte,
  siSwagger,
  siSymfony,
  siTraefikproxy,
  siUmami,
  siUptimekuma,
  siVaultwarden,
  siVikunja,
  siVite,
  siVuedotjs,
  siWordpress,
  type SimpleIcon,
} from "simple-icons";
import type { Service, ServiceKind } from "../shared/types.js";

interface BrandEntry {
  icon: SimpleIcon;
  aliases: readonly string[];
}

const CUSTOM_DOCMOST_ICON: SimpleIcon = {
  title: "Docmost",
  slug: "docmost",
  hex: "2563EB",
  source: "https://docmost.com",
  svg: "",
  path: "M5 2h9l5 5v15a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2V3a1 1 0 0 1 1-1Zm8 1.5V8h4.5L13 3.5ZM7 11h10v2H7v-2Zm0 4h10v2H7v-2Zm0 4h6v2H7v-2Z",
};

const CUSTOM_NOCODB_ICON: SimpleIcon = {
  title: "NocoDB",
  slug: "nocodb",
  hex: "4F46E5",
  source: "https://nocodb.com",
  svg: "",
  path: "M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm0 4v3h7V7H4Zm9 0v3h7V7h-7Zm-9 5v3h7v-3H4Zm9 0v3h7v-3h-7Zm-9 5v2h7v-2H4Zm9 0v2h7v-2h-7Z",
};

const CUSTOM_PLANKA_ICON: SimpleIcon = {
  title: "Planka",
  slug: "planka",
  hex: "0284C7",
  source: "https://planka.app",
  svg: "",
  path: "M4 3h16a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm1.5 3v12h3.5V6H5.5Zm5 0v8h3.5V6h-3.5Zm5 0v10h3.5V6h-3.5Z",
};

const BRAND_CATALOG: readonly BrandEntry[] = [
  // Databases & data engines
  { icon: siPostgresql, aliases: ["postgres", "postgresql", "pgvector", "postgis", "timescaledb", "pgbouncer"] },
  { icon: siRedis, aliases: ["redis", "valkey", "redis-stack", "redis-stack-server"] },
  { icon: siMariadb, aliases: ["mariadb"] },
  { icon: siMysql, aliases: ["mysql", "percona"] },
  { icon: siMongodb, aliases: ["mongo", "mongodb", "mongo-express"] },
  { icon: siSqlite, aliases: ["sqlite", "sqlite3", "libsql", "turso"] },
  { icon: siClickhouse, aliases: ["clickhouse", "clickhouse-server"] },
  { icon: siElasticsearch, aliases: ["elasticsearch", "elastic"] },
  { icon: siOpensearch, aliases: ["opensearch"] },
  { icon: siInfluxdb, aliases: ["influxdb", "influx"] },
  { icon: siNeo4j, aliases: ["neo4j"] },
  { icon: siCockroachlabs, aliases: ["cockroach", "cockroachdb"] },
  { icon: siDuckdb, aliases: ["duckdb"] },
  { icon: siApachecassandra, aliases: ["cassandra"] },
  { icon: siQdrant, aliases: ["qdrant"] },
  { icon: siMilvus, aliases: ["milvus"] },
  { icon: siMeilisearch, aliases: ["meilisearch", "meili"] },
  { icon: siSupabase, aliases: ["supabase"] },
  { icon: siPocketbase, aliases: ["pocketbase"] },
  { icon: siAppwrite, aliases: ["appwrite"] },
  { icon: siFirebase, aliases: ["firebase"] },
  { icon: siHasura, aliases: ["hasura", "graphql-engine"] },
  { icon: siPrisma, aliases: ["prisma"] },

  // Self-hosted apps & built-in templates
  { icon: siWordpress, aliases: ["wordpress", "wp"] },
  { icon: siN8n, aliases: ["n8n", "n8nio"] },
  { icon: siUptimekuma, aliases: ["uptime-kuma", "uptimekuma"] },
  { icon: siGrafana, aliases: ["grafana", "loki", "tempo"] },
  { icon: siPrometheus, aliases: ["prometheus", "alertmanager"] },
  { icon: siMinio, aliases: ["minio"] },
  { icon: siUmami, aliases: ["umami", "umami-software"] },
  { icon: siPlausibleanalytics, aliases: ["plausible", "plausibleanalytics"] },
  { icon: CUSTOM_DOCMOST_ICON, aliases: ["docmost"] },
  { icon: CUSTOM_NOCODB_ICON, aliases: ["nocodb"] },
  { icon: CUSTOM_PLANKA_ICON, aliases: ["planka"] },
  { icon: siVikunja, aliases: ["vikunja"] },
  { icon: siVaultwarden, aliases: ["vaultwarden"] },
  { icon: siBitwarden, aliases: ["bitwarden"] },
  { icon: siGitea, aliases: ["gitea"] },
  { icon: siForgejo, aliases: ["forgejo"] },
  { icon: siGitlab, aliases: ["gitlab"] },
  { icon: siMetabase, aliases: ["metabase"] },
  { icon: siGhost, aliases: ["ghost"] },
  { icon: siStrapi, aliases: ["strapi"] },
  { icon: siDirectus, aliases: ["directus"] },
  { icon: siPayloadcms, aliases: ["payload", "payloadcms"] },
  { icon: siSanity, aliases: ["sanity"] },
  { icon: siMedusa, aliases: ["medusa", "medusajs"] },
  { icon: siKeycloak, aliases: ["keycloak"] },
  { icon: siAuthentik, aliases: ["authentik"] },
  { icon: siSentry, aliases: ["sentry"] },
  { icon: siPosthog, aliases: ["posthog"] },
  { icon: siMatomo, aliases: ["matomo"] },
  { icon: siNextcloud, aliases: ["nextcloud"] },
  { icon: siImmich, aliases: ["immich", "immich-server"] },
  { icon: siJellyfin, aliases: ["jellyfin"] },
  { icon: siPlex, aliases: ["plex", "plexms"] },
  { icon: siHomeassistant, aliases: ["homeassistant", "home-assistant"] },
  { icon: siPortainer, aliases: ["portainer"] },
  { icon: siOutline, aliases: ["outline"] },
  { icon: siBookstack, aliases: ["bookstack"] },
  { icon: siMattermost, aliases: ["mattermost"] },
  { icon: siMatrix, aliases: ["matrix", "synapse", "dendrite"] },
  { icon: siDiscourse, aliases: ["discourse"] },
  { icon: siCaldotcom, aliases: ["calcom", "cal.com"] },
  { icon: siPaperlessngx, aliases: ["paperless", "paperless-ngx"] },
  { icon: siBaserow, aliases: ["baserow"] },
  { icon: siListmonk, aliases: ["listmonk"] },
  { icon: siOllama, aliases: ["ollama"] },
  { icon: siHuggingface, aliases: ["huggingface", "text-generation-inference"] },
  { icon: siJupyter, aliases: ["jupyter", "jupyterlab"] },

  // Proxies, brokers & infrastructure
  { icon: siNginx, aliases: ["nginx", "nginx-site", "openresty"] },
  { icon: siCaddy, aliases: ["caddy"] },
  { icon: siTraefikproxy, aliases: ["traefik"] },
  { icon: siApache, aliases: ["httpd", "apache", "apache2"] },
  { icon: siHaproxy, aliases: ["haproxy"] },
  { icon: siEnvoyproxy, aliases: ["envoy", "envoyproxy"] },
  { icon: siCloudflare, aliases: ["cloudflared", "cloudflare"] },
  { icon: siRabbitmq, aliases: ["rabbitmq"] },
  { icon: siApachekafka, aliases: ["kafka", "redpanda"] },
  { icon: siNatsdotio, aliases: ["nats"] },
  { icon: siCelery, aliases: ["celery"] },
  { icon: siDocker, aliases: ["docker", "dind", "registry"] },
  { icon: siKubernetes, aliases: ["k8s", "kubernetes", "k3s"] },
  { icon: siGraphql, aliases: ["graphql"] },
  { icon: siSwagger, aliases: ["swagger", "swagger-ui"] },

  // Runtimes & web frameworks
  { icon: siNextdotjs, aliases: ["nextjs", "next-js", "next"] },
  { icon: siNuxt, aliases: ["nuxt", "nuxtjs"] },
  { icon: siRemix, aliases: ["remix"] },
  { icon: siAstro, aliases: ["astro"] },
  { icon: siSvelte, aliases: ["svelte", "sveltekit"] },
  { icon: siReact, aliases: ["react"] },
  { icon: siVuedotjs, aliases: ["vue", "vuejs"] },
  { icon: siAngular, aliases: ["angular"] },
  { icon: siVite, aliases: ["vite"] },
  { icon: siNestjs, aliases: ["nestjs", "nest"] },
  { icon: siExpress, aliases: ["express", "expressjs"] },
  { icon: siFastify, aliases: ["fastify"] },
  { icon: siFastapi, aliases: ["fastapi"] },
  { icon: siDjango, aliases: ["django"] },
  { icon: siFlask, aliases: ["flask"] },
  { icon: siLaravel, aliases: ["laravel"] },
  { icon: siRubyonrails, aliases: ["rails", "rubyonrails"] },
  { icon: siSymfony, aliases: ["symfony"] },
  { icon: siNodedotjs, aliases: ["node", "nodejs"] },
  { icon: siBun, aliases: ["bun", "oven"] },
  { icon: siDeno, aliases: ["deno", "denoland"] },
  { icon: siPython, aliases: ["python", "python3", "uvicorn", "gunicorn"] },
  { icon: siGo, aliases: ["golang"] },
  { icon: siRust, aliases: ["rust", "cargo"] },
  { icon: siPhp, aliases: ["php", "php-fpm"] },
  { icon: siRuby, aliases: ["ruby"] },
  { icon: siDotnet, aliases: ["dotnet", "aspnet"] },
  { icon: siElixir, aliases: ["elixir", "phoenix"] },
  { icon: siOpenjdk, aliases: ["openjdk", "temurin", "eclipse-temurin", "java"] },
  { icon: siSpringboot, aliases: ["springboot", "spring-boot"] },
  { icon: siPuppeteer, aliases: ["puppeteer"] },
  { icon: siSelenium, aliases: ["selenium"] },
  { icon: siStripe, aliases: ["stripe"] },
  { icon: siShopify, aliases: ["shopify"] },
  { icon: siResend, aliases: ["resend"] },
  { icon: siGithub, aliases: ["github"] },
];

const ALIAS_MAP = new Map<string, SimpleIcon>();
for (const entry of BRAND_CATALOG) {
  ALIAS_MAP.set(entry.icon.slug.toLowerCase(), entry.icon);
  for (const alias of entry.aliases) {
    ALIAS_MAP.set(alias.toLowerCase(), entry.icon);
  }
}

const KIND_MAP: Partial<Record<ServiceKind, SimpleIcon>> = {
  postgres: siPostgresql,
  redis: siRedis,
  mariadb: siMariadb,
  mysql: siMysql,
  mongodb: siMongodb,
};

function isNearBlackHex(hex: string): boolean {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const chroma = Math.max(r, g, b) - Math.min(r, g, b);
  return luminance < 0.12 || (chroma < 0.06 && luminance < 0.35);
}

function matchTokens(raw: string): SimpleIcon | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/@sha256:[a-f0-9]+$/i, "")
    .replace(/:[^/]+$/, "");
  if (!cleaned || cleaned === "panel-build") return null;

  const segments = cleaned
    .split("/")
    .filter((seg) => seg && !seg.includes(".") && seg !== "library");

  // Prefer the most specific image segment (repo name) first, then org segment
  for (let i = segments.length - 1; i >= 0; i--) {
    const seg = segments[i]!;
    const exact = ALIAS_MAP.get(seg);
    if (exact) return exact;
  }

  // Fallback to hyphen/underscore-delimited tokens in the repo segment
  const leaf = segments[segments.length - 1] ?? cleaned;
  const parts = leaf.split(/[-_.]+/).filter((part) => part.length >= 2);
  for (let i = 0; i < parts.length; i++) {
    const pair = i + 1 < parts.length ? `${parts[i]}-${parts[i + 1]}` : "";
    if (pair && ALIAS_MAP.has(pair)) return ALIAS_MAP.get(pair)!;
    const single = ALIAS_MAP.get(parts[i]!);
    if (single) return single;
  }
  return null;
}

export function resolveServiceBrandIcon(input: {
  kind?: ServiceKind | "database";
  image?: string;
  name?: string;
  repository?: string;
  templateId?: string;
}): SimpleIcon | null {
  if (input.templateId) {
    const byTemplate = ALIAS_MAP.get(input.templateId.toLowerCase());
    if (byTemplate) return byTemplate;
  }
  if (input.kind && input.kind !== "database" && KIND_MAP[input.kind]) {
    return KIND_MAP[input.kind]!;
  }
  if (input.image) {
    const byImage = matchTokens(input.image);
    if (byImage) return byImage;
  }
  if (input.repository) {
    // Only match the repo path itself (not the git host like github.com)
    const repoPath = input.repository
      .replace(/^https?:\/\/[^/]+\//i, "")
      .replace(/^git@[^:]+:/i, "")
      .replace(/\.git$/i, "");
    const byRepo = matchTokens(repoPath);
    if (byRepo) return byRepo;
  }
  if (input.name) {
    const byName = matchTokens(input.name);
    if (byName) return byName;
  }
  return null;
}

export function ServiceBrandIcon({
  service,
  kind,
  image,
  name,
  templateId,
  size = 22,
  status,
  className = "",
  title,
}: {
  service?: Pick<Service, "kind" | "image" | "name" | "source" | "state">;
  kind?: ServiceKind | "database";
  image?: string;
  name?: string;
  templateId?: string;
  size?: number;
  status?: Service["state"];
  className?: string;
  title?: string;
}) {
  const effectiveKind = service?.kind ?? kind;
  const effectiveStatus = status ?? service?.state;
  const repository = service?.source?.type === "git" ? service.source.repository : undefined;
  const brand = resolveServiceBrandIcon({
    kind: effectiveKind,
    image: service?.image ?? image,
    name: service?.name ?? name,
    repository,
    templateId,
  });

  const isMonochromeBrand = brand ? isNearBlackHex(brand.hex) : false;
  const brandStyle =
    brand && !isMonochromeBrand
      ? ({ "--sv-brand-color": `#${brand.hex}` } as CSSProperties)
      : undefined;

  const badgeClass = [
    "dashboard-service-icon",
    brand ? (isMonochromeBrand ? "is-brand-mono" : "has-brand") : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className={badgeClass}
      style={brandStyle}
      title={title ?? (effectiveStatus ? effectiveStatus.replaceAll("_", " ") : brand?.title)}
    >
      {brand ? (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          focusable="false"
        >
          <path d={brand.path} />
        </svg>
      ) : effectiveKind && effectiveKind !== "app" ? (
        <Database size={size} aria-hidden="true" />
      ) : (
        <Box size={size} aria-hidden="true" />
      )}
      {effectiveStatus ? (
        <span className={`sv-service-status-dot is-${effectiveStatus}`} aria-hidden="true" />
      ) : null}
    </span>
  );
}
