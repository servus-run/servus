import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { agentConfig } from '../apps/panel/src/agent/config.js';
import { hashPassword } from '../apps/panel/src/server/auth.js';
import { computeCatalogSha256 } from '../apps/panel/src/server/blueprint-compiler.js';
import { Store } from '../apps/panel/src/server/store.js';
import { SecurityStore } from '../apps/panel/src/server/security-store.js';
import { isServiceBuiltFromSource, type AgentSecurityScanFinding, type AgentSecurityScanResult, type VulnerabilitySeverity } from '../apps/panel/src/shared/security.js';
import type { AgentHostStorageResponse, AgentStorageContainer, AgentStorageVolume, DockerRuntimeEvent } from '../apps/panel/src/shared/host-admin.js';
import { snowflakeId } from '../apps/panel/src/shared/snowflake.js';
import { servusBlueprintSchema, type ServusBlueprintV1 } from '../apps/panel/src/shared/template-blueprint.js';

const root = resolve(import.meta.dirname, '..');
const dataDir = resolve(process.env.PANEL_DATA_DIR || join(root, '.data-sandbox'));
const reset = process.argv.includes('--reset');

if (reset && existsSync(dataDir)) {
  rmSync(dataDir, { recursive: true, force: true });
}
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
process.env.PANEL_DATA_DIR = dataDir;

const SANDBOX_EMAIL = 'test@test.pl';
const SANDBOX_PASSWORD = 'Test123@';

type SeedState = 'running' | 'stopped' | 'failed' | 'deploying';

interface SeedServiceSpec {
  name: string;
  image: string;
  port: number;
  kind?: 'app' | 'postgres' | 'redis' | 'mariadb' | 'mysql' | 'mongodb';
  domain?: string;
  state?: SeedState;
  lastError?: string;
  gitRepo?: string;
  database?: { database: string; user: string };
  cpu?: number;
  memoryMb?: number;
}

interface SeedProjectSpec {
  name: string;
  description: string;
  services: SeedServiceSpec[];
}

const EXTRA_PROJECT_BLUEPRINTS: Array<{
  name: string;
  description: string;
  domainSuffix: string;
  services: SeedServiceSpec[];
}> = [
  {
    name: 'enterprise-erp',
    description: 'Core enterprise ERP suite — finance, inventory, HR & BI',
    domainSuffix: 'erp.sandbox.local',
    services: [
      { name: 'erp-gateway', image: 'envoyproxy/envoy:v1.33', port: 8080, domain: 'gateway.erp.sandbox.local', cpu: 2, memoryMb: 512 },
      { name: 'erp-web-angular', image: 'angular-erp-web:19.1', port: 4200, domain: 'app.erp.sandbox.local', gitRepo: 'https://github.com/corp/erp-web' },
      { name: 'finance-dotnet', image: 'mcr.microsoft.com/dotnet/aspnet:9.0', port: 5000, domain: 'finance.erp.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'inventory-springboot', image: 'springboot-inventory:3.4', port: 8080, domain: 'inventory.erp.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'hr-symfony', image: 'symfony-hr:7.2-php8.4', port: 8000, domain: 'hr.erp.sandbox.local' },
      { name: 'payroll-java', image: 'openjdk:21-slim', port: 8080, domain: 'payroll.erp.sandbox.local' },
      { name: 'crm-nestjs', image: 'nestjs-crm:11.0', port: 3000, domain: 'crm.erp.sandbox.local' },
      { name: 'reporting-python', image: 'python:3.13-slim', port: 8000, domain: 'reports.erp.sandbox.local' },
      { name: 'webhooks-fastify', image: 'fastify-hooks:5.2', port: 3100, domain: 'hooks.erp.sandbox.local' },
      { name: 'email-resend-relay', image: 'resend-relay:node22', port: 3000, domain: 'mailer.erp.sandbox.local' },
      { name: 'erp-postgres-main', kind: 'postgres', image: 'postgres:18-alpine', port: 5432, database: { database: 'erp_main', user: 'erp_rw' }, cpu: 4, memoryMb: 2048 },
      { name: 'erp-postgres-finance', kind: 'postgres', image: 'postgres:17-alpine', port: 5432, database: { database: 'erp_finance', user: 'fin_rw' }, cpu: 2, memoryMb: 1024 },
      { name: 'erp-postgres-hr', kind: 'postgres', image: 'postgres:17-alpine', port: 5432, database: { database: 'erp_hr', user: 'hr_rw' }, cpu: 2, memoryMb: 1024 },
      { name: 'erp-redis-locks', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'erp-redis-cache', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'erp-rabbitmq', image: 'rabbitmq:4-management-alpine', port: 15672, domain: 'mq.erp.sandbox.local' },
      { name: 'erp-kafka', image: 'apache/kafka:3.9', port: 9092 },
      { name: 'erp-opensearch', image: 'opensearchproject/opensearch:2.18', port: 9200 },
      { name: 'erp-minio-docs', image: 'minio/minio:latest', port: 9001, domain: 'files.erp.sandbox.local' },
      { name: 'erp-grafana', image: 'grafana/grafana:11.5', port: 3000, domain: 'metrics.erp.sandbox.local' },
      { name: 'erp-pdf-export', image: 'ghcr.io/puppeteer/puppeteer:24', port: 3200, state: 'deploying' },
      { name: 'erp-audit-sync', image: 'golang:1.24-alpine', port: 8090, state: 'failed', lastError: 'Postgres migration lock timeout after 60s on schema v42' },
    ],
  },
  {
    name: 'agency-clients',
    description: 'Hosted client storefronts, CMS sites & landing pages',
    domainSuffix: 'clients.sandbox.local',
    services: [
      { name: 'nordic-shop-shopify', image: 'shopify-hydrogen:2025.1', port: 3000, domain: 'nordic.clients.sandbox.local' },
      { name: 'bistro-wordpress', image: 'wordpress:6.7-php8.3-apache', port: 80, domain: 'bistro.clients.sandbox.local' },
      { name: 'studio-payloadcms', image: 'payloadcms-site:3.20', port: 3000, domain: 'studio.clients.sandbox.local' },
      { name: 'gallery-sanity', image: 'sanity-web:3.70', port: 3000, domain: 'gallery.clients.sandbox.local' },
      { name: 'dental-astro', image: 'astro-dental:5.2', port: 4321, domain: 'dental.clients.sandbox.local' },
      { name: 'lawfirm-ghost', image: 'ghost:5-alpine', port: 2368, domain: 'law.clients.sandbox.local' },
      { name: 'bakery-strapi', image: 'strapi/strapi:5.8', port: 1337, domain: 'bakery.clients.sandbox.local' },
      { name: 'hotel-directus', image: 'directus/directus:11.4', port: 8055, domain: 'hotel.clients.sandbox.local' },
      { name: 'vet-nextjs', image: 'nextjs-vet:15.2', port: 3000, domain: 'vet.clients.sandbox.local' },
      { name: 'architect-remix', image: 'remix-portfolio:2.15', port: 3000, domain: 'arch.clients.sandbox.local' },
      { name: 'coffee-nuxt', image: 'nuxt-roastery:3.15', port: 3000, domain: 'coffee.clients.sandbox.local' },
      { name: 'gym-svelte', image: 'sveltekit-gym:2.12', port: 3000, domain: 'gym.clients.sandbox.local' },
      { name: 'auto-laravel', image: 'laravel-dealer:11.30', port: 8080, domain: 'auto.clients.sandbox.local' },
      { name: 'spa-php', image: 'php:8.4-apache', port: 80, domain: 'spa.clients.sandbox.local', state: 'stopped' },
      { name: 'clients-mariadb', kind: 'mariadb', image: 'mariadb:11.6', port: 3306, database: { database: 'clients_wp', user: 'wp_admin' } },
      { name: 'clients-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432, database: { database: 'clients_cms', user: 'cms_rw' } },
      { name: 'clients-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
      { name: 'clients-caddy', image: 'caddy:2.9-alpine', port: 80, domain: 'edge.clients.sandbox.local' },
    ],
  },
];

interface GeneratedProjectSeed {
  name: string;
  description: string;
  stack: Array<{
    name: string;
    image: string;
    port: number;
    kind?: SeedServiceSpec['kind'];
    hasDomain?: boolean;
    state?: SeedState;
    lastError?: string;
    git?: boolean;
  }>;
}

const GENERATED_PROJECTS: GeneratedProjectSeed[] = [
  {
    name: 'eu-west-payments',
    description: 'SEPA & card payment gateway in EU-West',
    stack: [
      { name: 'payments-api-go', image: 'golang:1.24-alpine', port: 8080, hasDomain: true, git: true },
      { name: 'stripe-bridge', image: 'stripe-bridge:node22', port: 3000, hasDomain: true },
      { name: 'fraud-rust', image: 'rust:1.84-alpine', port: 8081 },
      { name: 'ledger-cockroach', image: 'cockroachdb/cockroach:v24.3', port: 26257 },
      { name: 'payments-postgres', kind: 'postgres', image: 'postgres:18-alpine', port: 5432 },
      { name: 'idempotency-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'settlement-worker', image: 'celery-settlement:python3.12', port: 5555 },
    ],
  },
  {
    name: 'us-east-checkout',
    description: 'High-throughput US checkout edge cluster',
    stack: [
      { name: 'checkout-nextjs', image: 'nextjs-checkout:15.2', port: 3000, hasDomain: true, git: true },
      { name: 'cart-bun', image: 'oven/bun:1.2-alpine', port: 3100, hasDomain: true },
      { name: 'tax-fastapi', image: 'fastapi-tax:python3.12', port: 8000 },
      { name: 'checkout-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'checkout-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'promo-sync', image: 'node:22-alpine', port: 3200, state: 'deploying' },
    ],
  },
  {
    name: 'logistics-fleet',
    description: 'Real-time GPS tracking & route optimization',
    stack: [
      { name: 'dispatch-react', image: 'react-dispatch:19.0', port: 3000, hasDomain: true },
      { name: 'routing-rust', image: 'rust:1.84-alpine', port: 8080, hasDomain: true },
      { name: 'gps-nats', image: 'nats:2.10-alpine', port: 4222 },
      { name: 'telemetry-influxdb', image: 'influxdb:2.7-alpine', port: 8086 },
      { name: 'fleet-postgis', kind: 'postgres', image: 'postgis/postgis:17-3.5', port: 5432 },
      { name: 'eta-python', image: 'python:3.12-slim', port: 8000 },
      { name: 'driver-ws-elixir', image: 'elixir:1.18-alpine', port: 4000, hasDomain: true },
    ],
  },
  {
    name: 'warehouse-wms',
    description: 'Barcode scanning, stock levels & fulfillment',
    stack: [
      { name: 'wms-portal-vue', image: 'vuejs-wms:3.5', port: 5173, hasDomain: true },
      { name: 'wms-dotnet-api', image: 'mcr.microsoft.com/dotnet/aspnet:9.0', port: 5000, hasDomain: true },
      { name: 'wms-mysql', kind: 'mysql', image: 'mysql:8.4', port: 3306 },
      { name: 'wms-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
      { name: 'label-printer-node', image: 'node:22-alpine', port: 4010 },
      { name: 'stock-rabbitmq', image: 'rabbitmq:4-alpine', port: 5672 },
    ],
  },
  {
    name: 'healthcare-ehr',
    description: 'Electronic health records & HL7 intake',
    stack: [
      { name: 'ehr-portal-angular', image: 'angular-ehr:19.1', port: 4200, hasDomain: true },
      { name: 'fhir-springboot', image: 'springboot-fhir:3.4', port: 8080, hasDomain: true },
      { name: 'auth-authentik', image: 'ghcr.io/goauthentik/server:2025.2', port: 9000, hasDomain: true },
      { name: 'ehr-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'dicom-minio', image: 'minio/minio:latest', port: 9001 },
      { name: 'hl7-kafka', image: 'apache/kafka:3.9', port: 9092 },
    ],
  },
  {
    name: 'telemed-portal',
    description: 'Video consultations, e-prescriptions & booking',
    stack: [
      { name: 'patient-nextjs', image: 'nextjs-patient:15.2', port: 3000, hasDomain: true },
      { name: 'booking-calcom', image: 'calcom/cal.com:v4.9', port: 3000, hasDomain: true },
      { name: 'signaling-elixir', image: 'elixir:1.18-alpine', port: 4000, hasDomain: true },
      { name: 'rx-fastapi', image: 'fastapi-rx:python3.12', port: 8000 },
      { name: 'telemed-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'telemed-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
    ],
  },
  {
    name: 'edtech-lms',
    description: 'Interactive courses, grading & student forums',
    stack: [
      { name: 'lms-web-remix', image: 'remix-lms:2.15', port: 3000, hasDomain: true },
      { name: 'lms-django', image: 'django:5.1-python3.12', port: 8000, hasDomain: true },
      { name: 'student-discourse', image: 'discourse/discourse:3.4', port: 3000, hasDomain: true },
      { name: 'grader-jupyter', image: 'jupyter/minimal-notebook:latest', port: 8888, hasDomain: true },
      { name: 'lms-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'lms-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
      { name: 'video-hls-nginx', image: 'nginx:alpine', port: 80, hasDomain: true },
    ],
  },
  {
    name: 'exam-platform',
    description: 'Timed proctored assessments & code sandboxes',
    stack: [
      { name: 'exam-sveltekit', image: 'sveltekit-exam:2.14', port: 3000, hasDomain: true },
      { name: 'runner-docker', image: 'docker:27-dind', port: 2375 },
      { name: 'exam-nestjs', image: 'nestjs-exam:11.0', port: 3000, hasDomain: true },
      { name: 'exam-postgres', kind: 'postgres', image: 'postgres:18-alpine', port: 5432 },
      { name: 'exam-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
      { name: 'plagiarism-flask', image: 'flask-check:python3.12', port: 5000, state: 'stopped' },
    ],
  },
  {
    name: 'gaming-matchmaking',
    description: 'Low-latency lobby matchmaking & player profiles',
    stack: [
      { name: 'matchmaker-rust', image: 'rust:1.84-alpine', port: 8080, hasDomain: true },
      { name: 'lobby-go', image: 'golang:1.24-alpine', port: 8081, hasDomain: true },
      { name: 'presence-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'profiles-mongodb', kind: 'mongodb', image: 'mongo:8.0', port: 27017 },
      { name: 'events-nats', image: 'nats:2.10-alpine', port: 4222 },
      { name: 'replay-minio', image: 'minio/minio:latest', port: 9001 },
      { name: 'anticheat-worker', image: 'python:3.12-slim', port: 8000, state: 'failed', lastError: 'gRPC upstream 10.0.4.12:50051 connection refused' },
    ],
  },
  {
    name: 'leaderboard-engine',
    description: 'Global seasonal rankings & tournament brackets',
    stack: [
      { name: 'rankings-bun', image: 'oven/bun:1.2-alpine', port: 3000, hasDomain: true },
      { name: 'rankings-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'stats-clickhouse', image: 'clickhouse/clickhouse-server:25.1', port: 8123 },
      { name: 'brackets-astro', image: 'astro-brackets:5.1', port: 4321, hasDomain: true },
      { name: 'history-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
    ],
  },
  {
    name: 'iot-telemetry',
    description: 'MQTT device ingestion, alerts & firmware OTA',
    stack: [
      { name: 'ingest-go', image: 'golang:1.24-alpine', port: 8080 },
      { name: 'ota-nginx', image: 'nginx:alpine', port: 80, hasDomain: true },
      { name: 'tsdb-influxdb', image: 'influxdb:2.7-alpine', port: 8086 },
      { name: 'iot-grafana', image: 'grafana/grafana:11.5', port: 3000, hasDomain: true },
      { name: 'devices-cassandra', image: 'cassandra:5.0', port: 9042 },
      { name: 'rules-n8n', image: 'docker.n8n.io/n8nio/n8n:1.78', port: 5678, hasDomain: true },
      { name: 'iot-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
    ],
  },
  {
    name: 'smart-grid-hub',
    description: 'Solar inverter monitoring & energy forecasting',
    stack: [
      { name: 'grid-dashboard-vue', image: 'vuejs-grid:3.5', port: 5173, hasDomain: true },
      { name: 'forecast-fastapi', image: 'fastapi-forecast:python3.12', port: 8000, hasDomain: true },
      { name: 'grid-timescaledb', kind: 'postgres', image: 'timescale/timescaledb:latest-pg17', port: 5432 },
      { name: 'grid-prometheus', image: 'prom/prometheus:v3.2', port: 9090 },
      { name: 'grid-homeassistant', image: 'ghcr.io/home-assistant/home-assistant:2025.2', port: 8123, hasDomain: true },
      { name: 'tariff-duckdb', image: 'duckdb-worker:1.2', port: 8085 },
    ],
  },
  {
    name: 'crypto-indexer',
    description: 'On-chain event indexer & GraphQL explorer',
    stack: [
      { name: 'indexer-rust', image: 'rust:1.84-alpine', port: 8080 },
      { name: 'explorer-nextjs', image: 'nextjs-explorer:15.2', port: 3000, hasDomain: true },
      { name: 'chain-graphql', image: 'hasura/graphql-engine:v2.45', port: 8080, hasDomain: true },
      { name: 'blocks-clickhouse', image: 'clickhouse/clickhouse-server:25.1', port: 8123 },
      { name: 'rpc-haproxy', image: 'haproxy:3.1-alpine', port: 8404 },
      { name: 'indexer-postgres', kind: 'postgres', image: 'postgres:18-alpine', port: 5432 },
      { name: 'mempool-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
    ],
  },
  {
    name: 'defi-analytics',
    description: 'Liquidity pool charts, alerts & portfolio API',
    stack: [
      { name: 'portfolio-vite', image: 'vite-defi:6.1', port: 5173, hasDomain: true },
      { name: 'prices-deno', image: 'denoland/deno:2.1', port: 8000, hasDomain: true },
      { name: 'graph-neo4j', image: 'neo4j:5.26-community', port: 7474, hasDomain: true },
      { name: 'defi-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'defi-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
      { name: 'alert-bot-node', image: 'node:22-alpine', port: 3000, state: 'stopped' },
    ],
  },
  {
    name: 'adtech-bidding',
    description: 'Real-time RTB auction engine & impression pixels',
    stack: [
      { name: 'bidder-rust', image: 'rust:1.84-alpine', port: 8080, hasDomain: true },
      { name: 'pixel-caddy', image: 'caddy:2.9-alpine', port: 80, hasDomain: true },
      { name: 'campaigns-go', image: 'golang:1.24-alpine', port: 8081, hasDomain: true },
      { name: 'clicks-clickhouse', image: 'clickhouse/clickhouse-server:25.1', port: 8123 },
      { name: 'budget-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'rtb-kafka', image: 'redpandadata/redpanda:v24.3', port: 9092 },
    ],
  },
  {
    name: 'social-feed',
    description: 'Community posts, timeline ranking & Matrix chat',
    stack: [
      { name: 'social-nextjs', image: 'nextjs-social:15.2', port: 3000, hasDomain: true },
      { name: 'feed-fastify', image: 'fastify-feed:5.2', port: 4000, hasDomain: true },
      { name: 'chat-matrix', image: 'matrixdotorg/synapse:v1.123', port: 8008, hasDomain: true },
      { name: 'search-meilisearch', image: 'getmeili/meilisearch:v1.12', port: 7700 },
      { name: 'social-postgres', kind: 'postgres', image: 'postgres:18-alpine', port: 5432 },
      { name: 'timeline-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'moderation-ollama', image: 'ollama/ollama:0.5.7', port: 11434, state: 'stopped' },
    ],
  },
  {
    name: 'video-transcoder',
    description: 'FFmpeg HLS encoding farm & asset streaming',
    stack: [
      { name: 'studio-react', image: 'react-studio:19.0', port: 3000, hasDomain: true },
      { name: 'upload-go', image: 'golang:1.24-alpine', port: 8080, hasDomain: true },
      { name: 'media-plex', image: 'plexinc/pms-docker:latest', port: 32400, hasDomain: true },
      { name: 'origin-nginx', image: 'nginx:alpine', port: 80, hasDomain: true },
      { name: 'assets-minio', image: 'minio/minio:latest', port: 9001 },
      { name: 'jobs-rabbitmq', image: 'rabbitmq:4-alpine', port: 5672 },
      { name: 'transcode-worker', image: 'python:3.12-slim', port: 8000, state: 'deploying' },
    ],
  },
  {
    name: 'podcast-cdn',
    description: 'RSS feed generator, analytics & audio hosting',
    stack: [
      { name: 'rss-deno', image: 'denoland/deno:2.1', port: 8000, hasDomain: true },
      { name: 'web-astro', image: 'astro-podcast:5.2', port: 4321, hasDomain: true },
      { name: 'downloads-umami', image: 'ghcr.io/umami-software/umami:postgresql-latest', port: 3000, hasDomain: true },
      { name: 'podcast-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'audio-minio', image: 'minio/minio:latest', port: 9001 },
    ],
  },
  {
    name: 'crm-sales',
    description: 'Pipeline CRM, outbound campaigns & lead scoring',
    stack: [
      { name: 'crm-nuxt', image: 'nuxt-crm:3.15', port: 3000, hasDomain: true },
      { name: 'crm-rails', image: 'rubyonrails-crm:8.0', port: 3000, hasDomain: true },
      { name: 'newsletter-listmonk', image: 'listmonk/listmonk:v4.1', port: 9000, hasDomain: true },
      { name: 'scoring-fastapi', image: 'fastapi-scoring:python3.12', port: 8000 },
      { name: 'crm-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'crm-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
    ],
  },
  {
    name: 'support-helpdesk',
    description: 'Customer ticketing, knowledge base & status page',
    stack: [
      { name: 'helpdesk-rails', image: 'ruby:3.3-alpine', port: 3000, hasDomain: true },
      { name: 'kb-bookstack', image: 'lscr.io/linuxserver/bookstack:latest', port: 80, hasDomain: true },
      { name: 'status-uptime-kuma', image: 'louislam/uptime-kuma:1.23', port: 3001, hasDomain: true },
      { name: 'bot-n8n', image: 'docker.n8n.io/n8nio/n8n:1.78', port: 5678, hasDomain: true },
      { name: 'helpdesk-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'helpdesk-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
    ],
  },
  {
    name: 'booking-engine',
    description: 'Hotel & venue reservation engine with channel sync',
    stack: [
      { name: 'booking-nextjs', image: 'nextjs-booking:15.2', port: 3000, hasDomain: true },
      { name: 'availability-laravel', image: 'laravel-avail:11.30', port: 8080, hasDomain: true },
      { name: 'calendar-calcom', image: 'calcom/cal.com:v4.9', port: 3000, hasDomain: true },
      { name: 'booking-mysql', kind: 'mysql', image: 'mysql:8.4', port: 3306 },
      { name: 'booking-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
      { name: 'ical-sync-worker', image: 'php:8.4-cli', port: 9000, state: 'failed', lastError: 'Upstream OTA channel API returned HTTP 503 for 15m' },
    ],
  },
  {
    name: 'real-estate-mls',
    description: 'Property listings, map search & virtual tours',
    stack: [
      { name: 'mls-nuxt', image: 'nuxt-mls:3.15', port: 3000, hasDomain: true },
      { name: 'mls-django', image: 'django:5.1-python3.12', port: 8000, hasDomain: true },
      { name: 'listings-elasticsearch', image: 'elasticsearch:8.17.1', port: 9200 },
      { name: 'mls-postgis', kind: 'postgres', image: 'postgis/postgis:17-3.5', port: 5432 },
      { name: 'tours-minio', image: 'minio/minio:latest', port: 9001 },
      { name: 'scraper-puppeteer', image: 'ghcr.io/puppeteer/puppeteer:24', port: 3200, state: 'stopped' },
    ],
  },
  {
    name: 'travel-search',
    description: 'Flight & train aggregator with fare caching',
    stack: [
      { name: 'travel-sveltekit', image: 'sveltekit-travel:2.14', port: 3000, hasDomain: true },
      { name: 'fares-go', image: 'golang:1.24-alpine', port: 8080, hasDomain: true },
      { name: 'fares-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'routes-neo4j', image: 'neo4j:5.26-community', port: 7474 },
      { name: 'travel-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'alerts-bun', image: 'oven/bun:1.2-alpine', port: 3100 },
    ],
  },
  {
    name: 'delivery-dispatch',
    description: 'Last-mile courier app & restaurant order sync',
    stack: [
      { name: 'courier-nestjs', image: 'nestjs-courier:11.0', port: 3000, hasDomain: true },
      { name: 'ops-react', image: 'react-dispatch:19.0', port: 3000, hasDomain: true },
      { name: 'live-supabase', image: 'supabase/studio:202501', port: 3000, hasDomain: true },
      { name: 'dispatch-postgres', kind: 'postgres', image: 'postgres:18-alpine', port: 5432 },
      { name: 'dispatch-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379 },
      { name: 'eta-fastapi', image: 'fastapi-eta:python3.12', port: 8000 },
    ],
  },
  {
    name: 'restaurant-pos',
    description: 'Table ordering QR menus & kitchen display screens',
    stack: [
      { name: 'qr-menu-astro', image: 'astro-menu:5.2', port: 4321, hasDomain: true },
      { name: 'kds-svelte', image: 'svelte-kds:5.2', port: 3000, hasDomain: true },
      { name: 'pos-pocketbase', image: 'ghcr.io/muchobien/pocketbase:0.25', port: 8090, hasDomain: true },
      { name: 'pos-sqlite-sync', image: 'libsql-server:0.24', port: 8080 },
      { name: 'receipt-express', image: 'express-pos:node22', port: 3001 },
    ],
  },
  {
    name: 'fitness-tracker',
    description: 'Workout logs, wearable sync & coaching app',
    stack: [
      { name: 'coach-nextjs', image: 'nextjs-coach:15.2', port: 3000, hasDomain: true },
      { name: 'sync-appwrite', image: 'appwrite/appwrite:1.6', port: 80, hasDomain: true },
      { name: 'metrics-influxdb', image: 'influxdb:2.7-alpine', port: 8086 },
      { name: 'fitness-mariadb', kind: 'mariadb', image: 'mariadb:11.6', port: 3306 },
      { name: 'fitness-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379 },
    ],
  },
  {
    name: 'hr-recruiting',
    description: 'Applicant tracking, CV parsing & interview scheduling',
    stack: [
      { name: 'careers-remix', image: 'remix-careers:2.15', port: 3000, hasDomain: true },
      { name: 'ats-laravel', image: 'laravel-ats:11.30', port: 8080, hasDomain: true },
      { name: 'cv-parser-python', image: 'python:3.12-slim', port: 8000 },
      { name: 'ats-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'ats-meilisearch', image: 'getmeili/meilisearch:v1.12', port: 7700 },
      { name: 'interviews-baserow', image: 'baserow/baserow:1.31', port: 80, hasDomain: true, state: 'stopped' },
    ],
  },
  {
    name: 'legal-docs',
    description: 'Contract archive, OCR indexing & e-signature API',
    stack: [
      { name: 'archive-paperless', image: 'ghcr.io/paperless-ngx/paperless-ngx:2.14', port: 8000, hasDomain: true },
      { name: 'esign-nestjs', image: 'nestjs-esign:11.0', port: 3000, hasDomain: true },
      { name: 'vault-bitwarden', image: 'bitwarden/self-host:2025.1', port: 8080, hasDomain: true },
      { name: 'legal-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'legal-minio', image: 'minio/minio:latest', port: 9001 },
    ],
  },
  {
    name: 'security-siem',
    description: 'SIEM log ingestion, vulnerability alerts & SSO',
    stack: [
      { name: 'siem-opensearch', image: 'opensearchproject/opensearch:2.18', port: 9200, hasDomain: true },
      { name: 'siem-grafana', image: 'grafana/grafana:11.5', port: 3000, hasDomain: true },
      { name: 'sso-keycloak', image: 'quay.io/keycloak/keycloak:26.1', port: 8080, hasDomain: true },
      { name: 'siem-sentry', image: 'getsentry/sentry:25.1', port: 9000, hasDomain: true },
      { name: 'siem-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
      { name: 'scanner-go', image: 'golang:1.24-alpine', port: 8080, state: 'failed', lastError: 'CVE feed mirror TLS certificate expired' },
    ],
  },
  {
    name: 'ci-runners',
    description: 'Self-hosted Git mirrors, build runners & container UI',
    stack: [
      { name: 'git-gitea', image: 'gitea/gitea:1.23', port: 3000, hasDomain: true },
      { name: 'mirror-gitlab', image: 'gitlab/gitlab-ce:17.8', port: 80, hasDomain: true, state: 'stopped' },
      { name: 'docker-portainer', image: 'portainer/portainer-ce:2.25', port: 9000, hasDomain: true },
      { name: 'k3s-agent', image: 'rancher/k3s:v1.31', port: 6443 },
      { name: 'artifact-registry', image: 'registry:2.8', port: 5000, hasDomain: true },
      { name: 'ci-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
    ],
  },
  {
    name: 'design-system',
    description: 'Component docs, Storybook previews & visual diffing',
    stack: [
      { name: 'storybook-vite', image: 'vite-storybook:6.1', port: 6006, hasDomain: true },
      { name: 'tokens-astro', image: 'astro-tokens:5.2', port: 4321, hasDomain: true },
      { name: 'icons-nginx', image: 'nginx:alpine', port: 80, hasDomain: true },
      { name: 'visual-selenium', image: 'selenium/standalone-chromium:4.28', port: 4444, state: 'stopped' },
    ],
  },
  {
    name: 'docs-portal',
    description: 'Public developer docs, OpenAPI playground & search',
    stack: [
      { name: 'docs-astro', image: 'astro-starlight:5.2', port: 4321, hasDomain: true },
      { name: 'api-swagger', image: 'swaggerapi/swagger-ui:v5.18', port: 8080, hasDomain: true },
      { name: 'wiki-outline', image: 'docker.getoutline.com/outlinewiki/outline:0.82', port: 3000, hasDomain: true },
      { name: 'docs-meilisearch', image: 'getmeili/meilisearch:v1.12', port: 7700 },
      { name: 'docs-plausible', image: 'ghcr.io/plausible/community-edition:v2.1', port: 8000, hasDomain: true },
      { name: 'docs-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432 },
    ],
  },
  {
    name: 'legacy-monolith',
    description: 'Maintenance-mode PHP/Apache & MongoDB legacy stack',
    stack: [
      { name: 'legacy-apache', image: 'httpd:2.4-alpine', port: 80, hasDomain: true },
      { name: 'legacy-php-fpm', image: 'php:8.2-fpm-alpine', port: 9000 },
      { name: 'legacy-mongodb', kind: 'mongodb', image: 'mongo:7.0', port: 27017 },
      { name: 'legacy-mysql', kind: 'mysql', image: 'mysql:8.0', port: 3306 },
      { name: 'legacy-cron', image: 'python:3.11-slim', port: 8000, state: 'stopped' },
    ],
  },
  {
    name: 'sandbox-archive',
    description: 'Empty archived workspace for testing empty state',
    stack: [],
  },
];

const BUILT_EXTRA_PROJECTS: SeedProjectSpec[] = [
  ...EXTRA_PROJECT_BLUEPRINTS.map(({ name, description, services }) => ({ name, description, services })),
  ...GENERATED_PROJECTS.map((proj) => ({
    name: proj.name,
    description: proj.description,
    services: proj.stack.map((s): SeedServiceSpec => ({
      name: s.name,
      image: s.image,
      port: s.port,
      kind: s.kind,
      domain: s.hasDomain ? `${s.name}.${proj.name}.sandbox.local` : undefined,
      state: s.state,
      lastError: s.lastError,
      gitRepo: s.git ? `https://github.com/acme/${proj.name}-${s.name}` : undefined,
      ...(s.kind && s.kind !== 'app' && s.kind !== 'redis'
        ? { database: { database: `${proj.name.replace(/-/g, '_')}_db`, user: `${proj.name.replace(/-/g, '_').slice(0, 12)}_rw` } }
        : {}),
    })),
  })),
];

export const SANDBOX_CATALOG: SeedProjectSpec[] = [
  {
    name: 'shop-prod',
    description: 'Production storefront, checkout & order pipeline',
    services: [
      { name: 'storefront-api', image: 'node:22-alpine', port: 3000, domain: 'api.sandbox.local', gitRepo: 'https://github.com/example/storefront-api', cpu: 2, memoryMb: 512 },
      { name: 'postgres-18', kind: 'postgres', image: 'postgres:18-alpine', port: 5432, database: { database: 'shop', user: 'shop_app' }, cpu: 2, memoryMb: 1024 },
      { name: 'redis-cache', kind: 'redis', image: 'redis:7-alpine', port: 6379, cpu: 1, memoryMb: 256 },
      { name: 'nextjs-storefront', image: 'nextjs-storefront:15.2', port: 3000, domain: 'shop.sandbox.local', gitRepo: 'https://github.com/example/nextjs-storefront', cpu: 2, memoryMb: 512 },
      { name: 'medusa-checkout', image: 'medusajs/medusa:2.4', port: 9000, domain: 'checkout.sandbox.local', cpu: 2, memoryMb: 512 },
      { name: 'meilisearch-catalog', image: 'getmeili/meilisearch:v1.12', port: 7700, domain: 'search.shop.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'stripe-webhooks', image: 'stripe/stripe-cli:v1.24', port: 4100, domain: 'hooks.shop.sandbox.local', cpu: 0.5, memoryMb: 256 },
      { name: 'rabbitmq-orders', image: 'rabbitmq:4-management-alpine', port: 15672, domain: 'mq.shop.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'img-resizer-worker', image: 'rust:1.84-alpine', port: 8080, state: 'failed', lastError: 'OOMKilled: container exceeded 256MB memory limit during WebP batch', cpu: 1, memoryMb: 256 },
    ],
  },
  {
    name: 'saas-core',
    description: 'Multi-tenant SaaS control plane & microservices',
    services: [
      { name: 'web-dashboard', image: 'nextjs-dashboard:4.8', port: 3000, domain: 'app.acme.sandbox.local', gitRepo: 'https://github.com/acme/web-dashboard', cpu: 2, memoryMb: 512 },
      { name: 'nestjs-api', image: 'nestjs-core:2.14', port: 4000, domain: 'api.acme.sandbox.local', gitRepo: 'https://github.com/acme/nestjs-api', cpu: 2, memoryMb: 1024 },
      { name: 'graphql-gateway', image: 'hasura/graphql-engine:v2.45', port: 8080, domain: 'gql.acme.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'auth-keycloak', image: 'quay.io/keycloak/keycloak:26.1', port: 8080, domain: 'sso.acme.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'primary-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432, database: { database: 'acme_core', user: 'acme_rw' }, cpu: 4, memoryMb: 2048 },
      { name: 'replica-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432, database: { database: 'acme_ro', user: 'acme_ro' }, cpu: 2, memoryMb: 1024 },
      { name: 'session-redis', kind: 'redis', image: 'redis:7.4-alpine', port: 6379, cpu: 1, memoryMb: 512 },
      { name: 'billing-go', image: 'golang:1.24-alpine', port: 8081, domain: 'billing.acme.sandbox.local', gitRepo: 'https://github.com/acme/billing-go', cpu: 1, memoryMb: 256 },
      { name: 'notifications-bun', image: 'oven/bun:1.2-alpine', port: 3100, domain: 'notify.acme.sandbox.local', cpu: 1, memoryMb: 256 },
      { name: 'pdf-puppeteer', image: 'ghcr.io/puppeteer/puppeteer:24', port: 3200, state: 'stopped', cpu: 2, memoryMb: 1024 },
      { name: 'kafka-events', image: 'redpandadata/redpanda:v24.3', port: 9092, cpu: 2, memoryMb: 1024 },
      { name: 'swagger-docs', image: 'swaggerapi/swagger-ui:v5.18', port: 8080, domain: 'docs-api.acme.sandbox.local', cpu: 0.5, memoryMb: 128 },
    ],
  },
  {
    name: 'ai-platform',
    description: 'LLM inference, vector indexes & agent pipelines',
    services: [
      { name: 'ollama-inference', image: 'ollama/ollama:0.5.7', port: 11434, domain: 'ollama.ai.sandbox.local', cpu: 4, memoryMb: 4096 },
      { name: 'fastapi-agents', image: 'tiangolo/uvicorn-gunicorn-fastapi:python3.12', port: 8000, domain: 'agents.ai.sandbox.local', gitRepo: 'https://github.com/acme/ai-agents', cpu: 2, memoryMb: 1024 },
      { name: 'qdrant-vectors', image: 'qdrant/qdrant:v1.13', port: 6333, domain: 'qdrant.ai.sandbox.local', cpu: 2, memoryMb: 2048 },
      { name: 'milvus-index', image: 'milvusdb/milvus:v2.5', port: 19530, state: 'stopped', cpu: 2, memoryMb: 2048 },
      { name: 'huggingface-tgi', image: 'ghcr.io/huggingface/text-generation-inference:3.0', port: 8080, domain: 'tgi.ai.sandbox.local', state: 'failed', lastError: 'CUDA runtime unavailable on host node (exit code 134)', cpu: 4, memoryMb: 4096 },
      { name: 'jupyter-lab', image: 'jupyter/scipy-notebook:latest', port: 8888, domain: 'notebooks.ai.sandbox.local', cpu: 2, memoryMb: 2048 },
      { name: 'celery-embeddings', image: 'celery-worker:python3.12', port: 5555, cpu: 2, memoryMb: 1024 },
      { name: 'pgvector-store', kind: 'postgres', image: 'pgvector/pgvector:pg17', port: 5432, database: { database: 'embeddings', user: 'vec_user' }, cpu: 2, memoryMb: 1024 },
    ],
  },
  {
    name: 'observability',
    description: 'Metrics, tracing, uptime checks & error aggregation',
    services: [
      { name: 'grafana-dashboards', image: 'grafana/grafana:11.5', port: 3000, domain: 'grafana.ops.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'prometheus-core', image: 'prom/prometheus:v3.2', port: 9090, domain: 'prom.ops.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'uptime-kuma', image: 'louislam/uptime-kuma:1.23', port: 3001, domain: 'status.ops.sandbox.local', cpu: 0.5, memoryMb: 256 },
      { name: 'sentry-relay', image: 'getsentry/sentry:25.1', port: 9000, domain: 'sentry.ops.sandbox.local', cpu: 2, memoryMb: 2048 },
      { name: 'influxdb-metrics', image: 'influxdb:2.7-alpine', port: 8086, cpu: 1, memoryMb: 512 },
      { name: 'elasticsearch-logs', image: 'elasticsearch:8.17.1', port: 9200, cpu: 2, memoryMb: 2048 },
      { name: 'nats-telemetry', image: 'nats:2.10-alpine', port: 4222, cpu: 0.5, memoryMb: 256 },
    ],
  },
  {
    name: 'data-analytics',
    description: 'Product analytics, BI dashboards & OLAP warehouse',
    services: [
      { name: 'posthog-analytics', image: 'posthog/posthog:latest', port: 8000, domain: 'posthog.data.sandbox.local', cpu: 2, memoryMb: 2048 },
      { name: 'plausible-web', image: 'ghcr.io/plausible/community-edition:v2.1', port: 8000, domain: 'plausible.data.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'umami-stats', image: 'ghcr.io/umami-software/umami:postgresql-latest', port: 3000, domain: 'umami.data.sandbox.local', cpu: 0.5, memoryMb: 256 },
      { name: 'metabase-bi', image: 'metabase/metabase:v0.52', port: 3000, domain: 'bi.data.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'clickhouse-olap', image: 'clickhouse/clickhouse-server:25.1', port: 8123, cpu: 4, memoryMb: 2048 },
      { name: 'matomo-tracker', image: 'matomo:5-apache', port: 80, domain: 'matomo.data.sandbox.local', state: 'stopped', cpu: 1, memoryMb: 512 },
      { name: 'analytics-postgres', kind: 'postgres', image: 'postgres:17-alpine', port: 5432, database: { database: 'analytics', user: 'bi_user' }, cpu: 2, memoryMb: 1024 },
    ],
  },
  {
    name: 'cms-marketing',
    description: 'Public marketing sites, headless CMS & campaigns',
    services: [
      { name: 'astro-landing', image: 'astro-marketing:1.8', port: 4321, domain: 'www.sandbox.local', gitRepo: 'https://github.com/acme/marketing-site', cpu: 1, memoryMb: 256 },
      { name: 'ghost-blog', image: 'ghost:5-alpine', port: 2368, domain: 'blog.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'strapi-cms', image: 'strapi/strapi:5.8', port: 1337, domain: 'cms.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'directus-studio', image: 'directus/directus:11.4', port: 8055, domain: 'directus.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'wordpress-promo', image: 'wordpress:6.7-php8.3-apache', port: 80, domain: 'promo.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'listmonk-newsletter', image: 'listmonk/listmonk:v4.1', port: 9000, domain: 'mail.sandbox.local', cpu: 0.5, memoryMb: 256 },
      { name: 'cms-mariadb', kind: 'mariadb', image: 'mariadb:11.6', port: 3306, database: { database: 'cms', user: 'cms_user' }, cpu: 1, memoryMb: 512 },
    ],
  },
  {
    name: 'automation-ops',
    description: 'Workflow automation, SSO identity & object storage',
    services: [
      { name: 'n8n-workflows', image: 'docker.n8n.io/n8nio/n8n:1.78', port: 5678, domain: 'n8n.ops.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'authentik-sso', image: 'ghcr.io/goauthentik/server:2025.2', port: 9000, domain: 'auth.ops.sandbox.local', cpu: 1, memoryMb: 1024 },
      { name: 'vaultwarden-secrets', image: 'vaultwarden/server:1.33', port: 80, domain: 'vault.ops.sandbox.local', cpu: 0.5, memoryMb: 256 },
      { name: 'minio-s3', image: 'minio/minio:latest', port: 9001, domain: 's3.ops.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'n8n-postgres', kind: 'postgres', image: 'postgres:16-alpine', port: 5432, database: { database: 'n8n', user: 'n8n_user' }, cpu: 1, memoryMb: 512 },
      { name: 'n8n-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379, cpu: 0.5, memoryMb: 256 },
    ],
  },
  {
    name: 'internal-tools',
    description: 'Engineering wiki, Git forge, team chat & scheduling',
    services: [
      { name: 'forgejo-git', image: 'codeberg.org/forgejo/forgejo:10', port: 3000, domain: 'git.team.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'outline-wiki', image: 'docker.getoutline.com/outlinewiki/outline:0.82', port: 3000, domain: 'wiki.team.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'mattermost-chat', image: 'mattermost/mattermost-team-edition:10.4', port: 8065, domain: 'chat.team.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'baserow-tables', image: 'baserow/baserow:1.31', port: 80, domain: 'tables.team.sandbox.local', cpu: 1, memoryMb: 1024 },
      { name: 'calcom-booking', image: 'calcom/cal.com:v4.9', port: 3000, domain: 'cal.team.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'paperless-archive', image: 'ghcr.io/paperless-ngx/paperless-ngx:2.14', port: 8000, domain: 'docs.team.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'bookstack-handbook', image: 'lscr.io/linuxserver/bookstack:latest', port: 80, domain: 'handbook.team.sandbox.local', state: 'stopped', cpu: 0.5, memoryMb: 256 },
    ],
  },
  {
    name: 'client-fintech',
    description: 'Dedicated ledger portal, MySQL & MongoDB audit store',
    services: [
      { name: 'laravel-portal', image: 'laravel-portal:3.2', port: 8080, domain: 'portal.fintech.sandbox.local', gitRepo: 'https://github.com/client/laravel-portal', cpu: 2, memoryMb: 512 },
      { name: 'springboot-ledger', image: 'springboot-ledger:21-jre', port: 8080, domain: 'ledger.fintech.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'fintech-mysql', kind: 'mysql', image: 'mysql:8.4', port: 3306, database: { database: 'fintech', user: 'ledger_rw' }, cpu: 2, memoryMb: 1024 },
      { name: 'audit-mongodb', kind: 'mongodb', image: 'mongo:8.0', port: 27017, database: { database: 'audit_log', user: 'audit_rw' }, cpu: 1, memoryMb: 1024 },
      { name: 'fintech-redis', kind: 'redis', image: 'redis:7-alpine', port: 6379, cpu: 1, memoryMb: 256 },
      { name: 'caddy-gateway', image: 'caddy:2.9-alpine', port: 80, domain: 'edge.fintech.sandbox.local', cpu: 0.5, memoryMb: 128 },
    ],
  },
  {
    name: 'media-home',
    description: 'Self-hosted media, photo library & home automation',
    services: [
      { name: 'immich-photos', image: 'ghcr.io/immich-app/immich-server:v1.126', port: 2283, domain: 'photos.home.sandbox.local', cpu: 2, memoryMb: 2048 },
      { name: 'jellyfin-stream', image: 'jellyfin/jellyfin:10.10', port: 8096, domain: 'media.home.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'nextcloud-drive', image: 'nextcloud:30-apache', port: 80, domain: 'cloud.home.sandbox.local', cpu: 2, memoryMb: 1024 },
      { name: 'homeassistant-iot', image: 'ghcr.io/home-assistant/home-assistant:2025.2', port: 8123, domain: 'ha.home.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'immich-postgres', kind: 'postgres', image: 'postgres:16-alpine', port: 5432, database: { database: 'immich', user: 'immich' }, cpu: 1, memoryMb: 512 },
    ],
  },
  {
    name: 'client-mobile-api',
    description: 'Mobile backend, realtime sockets & edge functions',
    services: [
      { name: 'supabase-studio', image: 'supabase/studio:202501', port: 3000, domain: 'supa.mobile.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'pocketbase-sync', image: 'ghcr.io/muchobien/pocketbase:0.25', port: 8090, domain: 'pb.mobile.sandbox.local', cpu: 0.5, memoryMb: 256 },
      { name: 'elixir-realtime', image: 'elixir:1.18-alpine', port: 4000, domain: 'ws.mobile.sandbox.local', cpu: 2, memoryMb: 512 },
      { name: 'django-admin', image: 'django:5.1-python3.12', port: 8000, domain: 'admin.mobile.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'deno-edge', image: 'denoland/deno:2.1', port: 8000, domain: 'edge.mobile.sandbox.local', state: 'failed', lastError: 'Healthcheck timed out after 30s on GET /healthz', cpu: 1, memoryMb: 256 },
    ],
  },
  {
    name: 'staging-qa',
    description: 'PR preview environments & browser QA runners',
    services: [
      { name: 'nuxt-preview', image: 'nuxt-app:pr-412', port: 3000, domain: 'nuxt.qa.sandbox.local', cpu: 1, memoryMb: 512 },
      { name: 'sveltekit-beta', image: 'sveltekit:beta', port: 3000, domain: 'svelte.qa.sandbox.local', cpu: 1, memoryMb: 256 },
      { name: 'vue-dashboard', image: 'vuejs-admin:next', port: 5173, domain: 'vue.qa.sandbox.local', cpu: 1, memoryMb: 256 },
      { name: 'rails-legacy', image: 'ruby:3.3-alpine', port: 3000, domain: 'rails.qa.sandbox.local', state: 'stopped', cpu: 1, memoryMb: 512 },
      { name: 'selenium-grid', image: 'selenium/standalone-chromium:4.28', port: 4444, state: 'stopped', cpu: 2, memoryMb: 1024 },
      { name: 'staging-postgres', kind: 'postgres', image: 'postgres:18-alpine', port: 5432, database: { database: 'staging', user: 'qa_user' }, cpu: 1, memoryMb: 512 },
    ],
  },
  {
    name: 'edge-infra',
    description: 'Reverse proxies, tunnels & private container registry',
    services: [
      { name: 'traefik-router', image: 'traefik:v3.3', port: 8080, domain: 'traefik.infra.sandbox.local', cpu: 1, memoryMb: 256 },
      { name: 'haproxy-lb', image: 'haproxy:3.1-alpine', port: 8404, domain: 'lb.infra.sandbox.local', cpu: 1, memoryMb: 256 },
      { name: 'envoy-mesh', image: 'envoyproxy/envoy:v1.33', port: 9901, cpu: 1, memoryMb: 512 },
      { name: 'cloudflared-tunnel', image: 'cloudflare/cloudflared:2025.2', port: 2000, cpu: 0.5, memoryMb: 128 },
      { name: 'docker-registry', image: 'registry:2.8', port: 5000, domain: 'registry.infra.sandbox.local', cpu: 1, memoryMb: 512 },
    ],
  },
  {
    name: 'test2',
    description: 'Staging sandbox services',
    services: [
      { name: 'test', image: 'nginx:alpine', port: 80, domain: 'test2-test.sandbox.local', cpu: 1, memoryMb: 256 },
      { name: 'express-webhook', image: 'express-hook:node22', port: 3000, domain: 'hook.test2.sandbox.local', cpu: 0.5, memoryMb: 256 },
    ],
  },
  {
    name: 'test',
    description: 'Empty scratch project',
    services: [],
  },
  ...BUILT_EXTRA_PROJECTS,
];

export function seedCatalogIntoStore(store: Store, adminId: string) {
  const now = new Date().toISOString();
  const applyState = (serviceId: string, actionId: string, state: SeedState = 'running', lastError?: string) => {
    const deployedRev = state === 'failed' || state === 'deploying' ? null : 1;
    store.db.prepare('UPDATE services SET state = ?, deployed_revision = ?, last_error = ?, updated_at = ? WHERE id = ?')
      .run(state, deployedRev, lastError ?? null, now, serviceId);
    const actionStatus = state === 'failed' ? 'failed' : state === 'deploying' ? 'running' : 'succeeded';
    const phase = state === 'failed' ? 'deploy' : state === 'deploying' ? 'building' : 'complete';
    store.db.prepare('UPDATE actions SET status = ?, phase = ?, error = ?, finished_at = ?, updated_at = ? WHERE id = ?')
      .run(actionStatus, phase, lastError ?? null, state === 'deploying' ? null : now, now, actionId);
    store.db.prepare('DELETE FROM jobs WHERE action_id = ?').run(actionId);
  };

  let createdProjects = 0;
  let createdServices = 0;
  const existingProjects = new Map(store.listProjects().map(p => [p.name, p]));

  for (const projSpec of SANDBOX_CATALOG) {
    let project = existingProjects.get(projSpec.name);
    if (!project) {
      project = store.createProject(projSpec.name, projSpec.description);
      existingProjects.set(project.name, project);
      createdProjects++;
    }
    const existingServices = new Set(store.listServices(project.id).map(s => s.name));
    for (const svcSpec of projSpec.services) {
      if (existingServices.has(svcSpec.name)) continue;
      const isDb = Boolean(svcSpec.kind && svcSpec.kind !== 'app');
      const hostname = svcSpec.domain ?? `${projSpec.name}-${svcSpec.name}.internal`;
      const created = store.createService(project.id, {
        name: svcSpec.name,
        kind: svcSpec.kind ?? 'app',
        image: svcSpec.image,
        port: svcSpec.port,
        hostname,
        domains: !isDb && svcSpec.domain
          ? [{ hostname: svcSpec.domain, port: svcSpec.port, primary: true, https: true }]
          : [],
        ...(svcSpec.gitRepo ? {
          source: {
            type: 'git' as const,
            repository: svcSpec.gitRepo,
            branch: 'main',
            context: '.',
            dockerfile: 'Dockerfile',
            builder: 'railpack' as const,
          },
        } : {}),
        ...(svcSpec.database ? { database: svcSpec.database } : {}),
        environment: !isDb ? [{ name: 'NODE_ENV', value: 'production' }, { name: 'PORT', value: String(svcSpec.port) }] : [],
        resources: { cpu: svcSpec.cpu ?? 1, memoryMb: svcSpec.memoryMb ?? 512 },
      }, adminId);
      applyState(created.service.id, created.action.id, svcSpec.state ?? 'running', svcSpec.lastError);
      createdServices++;
    }
  }
  return { createdProjects, createdServices };
}

async function seedIfEmpty() {
  const store = new Store(dataDir);
  try {
    if (store.isSetup()) return;
    const admin = store.setup(SANDBOX_EMAIL, await hashPassword(SANDBOX_PASSWORD));
    const { createdProjects, createdServices } = seedCatalogIntoStore(store, admin.id);
    enrichSandboxActivity(store, admin.id);
    store.recordAudit(admin.id, 'sandbox.seeded', 'catalog');
    console.log(`[sandbox] Seeded ${createdProjects} projects & ${createdServices} services in ${dataDir}`);
  } finally {
    store.close();
  }
}

function startMockAgent() {
  const cfg = agentConfig();
  if (existsSync(cfg.socketPath)) unlinkSync(cfg.socketPath);

  const states = new Map<string, 'running' | 'stopped'>();
  const bootedAt = Date.now();
  const jitter = (base: number, span: number, seed = 0) =>
    Number((base + Math.sin(Date.now() / 4500 + seed) * span).toFixed(2));
  let cachedCatalogAt = 0;
  let cachedServices: ReturnType<Store['listServices']> = [];
  const loadSandboxServices = () => {
    if (Date.now() - cachedCatalogAt < 5000 && cachedServices.length) return cachedServices;
    try {
      const store = new Store(dataDir);
      try {
        cachedServices = store.listServices();
        cachedCatalogAt = Date.now();
      } finally {
        store.close();
      }
    } catch { /* ignore if db not ready */ }
    return cachedServices;
  };
  let sandboxEventSeq = 1;
  const buildSandboxStorage = (): AgentHostStorageResponse => {
    const services = loadSandboxServices();
    const volumes: AgentStorageVolume[] = [
      {
        name: 'panel-ingress-certs',
        mountpoint: '/var/lib/docker/volumes/panel-ingress-certs/_data',
        sizeBytes: 42_000_000,
        refCount: 1,
      },
    ];
    const containers: AgentStorageContainer[] = [
      {
        id: 'a0b1c2d3e4f5',
        name: 'panel-ingress.1',
        state: 'running',
        sizeRwBytes: 18_400_000,
        volumeNames: ['panel-ingress-certs'],
        bindMounts: [],
      },
    ];
    for (let i = 0; i < services.length; i++) {
      const svc = services[i]!;
      const seed = (parseInt(svc.id.slice(-6), 36) || (i + 1)) % 97;
      const isDb = (svc.kind ?? 'app') !== 'app';
      const isHeavyAiOrData = /ollama|qdrant|milvus|clickhouse|elasticsearch|posthog|grafana|postgres|pgvector|mariadb|mysql|minio/i.test(svc.name);
      const volNames: string[] = [];
      if (isDb || isHeavyAiOrData || i % 2 === 0) {
        const volName = `panel-data-${svc.id}-${isDb ? 'database' : 'data'}`;
        const baseMb = /ollama|clickhouse|elasticsearch|primary-postgres|pgvector/i.test(svc.name)
          ? 1_650 + seed * 48
          : isDb
            ? 380 + seed * 19
            : 120 + seed * 11;
        volumes.push({
          name: volName,
          mountpoint: `/var/lib/docker/volumes/${volName}/_data`,
          sizeBytes: baseMb * 1024 * 1024,
          refCount: svc.state === 'running' ? 1 : 0,
          serviceId: svc.id,
          projectId: svc.projectId,
          mountTarget: isDb ? '/var/lib/postgresql/data' : '/data',
        });
        volNames.push(volName);
      }
      if (svc.state === 'running' || svc.state === 'failed') {
        containers.push({
          id: `${svc.id.replace(/[^a-f0-9]/gi, '').padEnd(12, '0').slice(0, 12)}`,
          name: `panel-app-${svc.id}.1`,
          state: svc.state === 'failed' ? 'exited' : 'running',
          sizeRwBytes: (16 + (seed % 64)) * 1024 * 1024,
          serviceId: svc.id,
          projectId: svc.projectId,
          volumeNames: volNames,
          bindMounts: [],
        });
      }
    }
    const runningCount = containers.filter(c => c.state === 'running').length;
    const stoppedCount = containers.length - runningCount;
    const containersTotal = containers.reduce((sum, c) => sum + c.sizeRwBytes, 0);
    const containersReclaimable = containers.filter(c => c.state !== 'running').reduce((sum, c) => sum + c.sizeRwBytes, 0);
    const volumesTotal = volumes.reduce((sum, v) => sum + v.sizeBytes, 0);
    const activeVolumes = volumes.filter(v => v.refCount > 0).length;
    const imagesTotal = 1_280_000_000;
    const imagesReclaimable = 195_000_000;
    const cacheTotal = 340_000_000;
    const cacheReclaimable = 210_000_000;
    return {
      usage: {
        sampledAt: new Date().toISOString(),
        images: {
          count: 4,
          totalSizeBytes: imagesTotal,
          reclaimableBytes: imagesReclaimable,
          items: [
            { id: '9e2c1a4f7b11', tags: ['postgres:18-alpine'], sizeBytes: 420_000_000, inUse: true, createdAt: new Date(Date.now() - 86400_000 * 4).toISOString() },
            { id: '3b7d8e1a2c40', tags: ['node:22-alpine'], sizeBytes: 510_000_000, inUse: true, createdAt: new Date(Date.now() - 86400_000 * 2).toISOString() },
            { id: 'a12f90e44c19', tags: ['nginx:alpine'], sizeBytes: 155_000_000, inUse: true, createdAt: new Date(Date.now() - 86400_000 * 7).toISOString() },
            { id: '77c10e3b9f02', tags: ['redis:7-alpine'], sizeBytes: 195_000_000, inUse: false, createdAt: new Date(Date.now() - 86400_000 * 11).toISOString() },
          ],
        },
        containers: {
          count: containers.length,
          runningCount,
          stoppedCount,
          totalSizeBytes: containersTotal,
          reclaimableBytes: containersReclaimable,
        },
        volumes: {
          count: volumes.length,
          activeCount: activeVolumes,
          totalSizeBytes: volumesTotal,
        },
        buildCache: { count: 12, totalSizeBytes: cacheTotal, reclaimableBytes: cacheReclaimable },
        totalBytes: imagesTotal + containersTotal + volumesTotal + cacheTotal,
        totalReclaimableBytes: imagesReclaimable + containersReclaimable + cacheReclaimable,
      },
      volumes,
      containers,
    };
  };
  const makeSandboxEvent = (idx: number, timeMs = Date.now()): DockerRuntimeEvent => {
    const services = loadSandboxServices();
    const svc = services.length ? services[idx % services.length] : undefined;
    const failedSvc = services.find(s => s.state === 'failed') ?? svc;
    const templates: Array<() => Omit<DockerRuntimeEvent, 'id' | 'time' | 'timeMs'>> = [
      () => ({
        type: 'container',
        action: 'exec_create: /bin/sh -c node -e "fetch(\'http://127.0.0.1:\'+(process.env.PORT||4000)+\'/healthz\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"',
        actionName: 'exec_create',
        actionDetail: '/bin/sh -c node -e "fetch(\'http://127.0.0.1:\'+(process.env.PORT||4000)+\'/healthz\').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"',
        severity: 'info',
        actorId: (svc?.id ?? '8f31c0a9d211').slice(0, 12),
        actorName: svc ? `panel-app-${svc.id}.1` : 'panel-app-api.1',
        ...(svc ? { serviceId: svc.id, projectId: svc.projectId } : {}),
        attributes: { image: svc?.image ?? 'node:22-alpine', execID: `e${idx.toString(16).padStart(11, '0')}` },
      }),
      () => ({
        type: 'container',
        action: 'exec_start: /bin/sh -c bun -e "const r = await fetch(\'http://127.0.0.1:${PORT:-3000}/api/health\'); process.exit(r.ok ? 0 : 1)"',
        actionName: 'exec_start',
        actionDetail: '/bin/sh -c bun -e "const r = await fetch(\'http://127.0.0.1:${PORT:-3000}/api/health\'); process.exit(r.ok ? 0 : 1)"',
        severity: 'info',
        actorId: (svc?.id ?? '8f31c0a9d211').slice(0, 12),
        actorName: svc ? `panel-app-${svc.id}.1` : 'panel-app-api.1',
        ...(svc ? { serviceId: svc.id, projectId: svc.projectId } : {}),
        attributes: { image: svc?.image ?? 'oven/bun:1.2-alpine' },
      }),
      () => ({
        type: 'container',
        action: 'exec_die',
        actionName: 'exec_die',
        severity: 'info',
        actorId: (svc?.id ?? '8f31c0a9d211').slice(0, 12),
        actorName: svc ? `panel-app-${svc.id}.1` : 'panel-app-api.1',
        ...(svc ? { serviceId: svc.id, projectId: svc.projectId } : {}),
        attributes: { exitCode: '0', image: svc?.image ?? 'node:22-alpine' },
      }),
      () => ({
        type: 'container',
        action: 'health_status: healthy',
        actionName: 'health_status',
        actionDetail: 'healthy',
        severity: 'success',
        actorId: (svc?.id ?? '4b92e1c0a777').slice(0, 12),
        actorName: svc ? `panel-app-${svc.id}.1` : 'panel-app-postgres.1',
        ...(svc ? { serviceId: svc.id, projectId: svc.projectId } : {}),
        attributes: { image: svc?.image ?? 'postgres:18-alpine' },
      }),
      () => ({
        type: 'network',
        action: 'connect',
        actionName: 'connect',
        severity: 'success',
        actorId: 'net92ab4410',
        actorName: svc ? `panel-project-${svc.projectId.slice(0, 8)}` : 'panel-ingress',
        ...(svc ? { serviceId: svc.id, projectId: svc.projectId } : {}),
        attributes: { type: 'overlay', container: svc ? `panel-app-${svc.id}.1` : 'panel-ingress.1' },
      }),
      () => ({
        type: 'container',
        action: 'start',
        actionName: 'start',
        severity: 'success',
        actorId: (svc?.id ?? '2c88fa11e302').slice(0, 12),
        actorName: svc ? `panel-app-${svc.id}.1` : 'panel-app-web.1',
        ...(svc ? { serviceId: svc.id, projectId: svc.projectId } : {}),
        attributes: { image: svc?.image ?? 'nginx:alpine' },
      }),
      () => ({
        type: 'volume',
        action: 'mount',
        actionName: 'mount',
        severity: 'success',
        actorId: svc ? `panel-data-${svc.id}-data` : 'panel-data-db',
        actorName: svc ? `panel-data-${svc.id}-data` : 'panel-data-db',
        ...(svc ? { serviceId: svc.id, projectId: svc.projectId } : {}),
        attributes: { driver: 'local', destination: '/data' },
      }),
      () => ({
        type: 'image',
        action: 'pull',
        actionName: 'pull',
        severity: 'success',
        actorId: svc?.image ?? 'postgres:18-alpine',
        actorName: svc?.image ?? 'postgres:18-alpine',
        ...(svc ? { serviceId: svc.id, projectId: svc.projectId } : {}),
        attributes: { name: svc?.image ?? 'postgres:18-alpine' },
      }),
      () => ({
        type: 'container',
        action: 'die',
        actionName: 'die',
        severity: 'error',
        actorId: (failedSvc?.id ?? 'd9104f22c881').slice(0, 12),
        actorName: failedSvc ? `panel-app-${failedSvc.id}.1` : 'panel-app-worker.1',
        ...(failedSvc ? { serviceId: failedSvc.id, projectId: failedSvc.projectId } : {}),
        attributes: { exitCode: '137', signal: '9', image: failedSvc?.image ?? 'rust:1.84-alpine' },
      }),
    ];
    const picked = templates[idx % templates.length]!();
    return {
      ...picked,
      id: `${timeMs}-${sandboxEventSeq++}`,
      time: new Date(timeMs).toISOString(),
      timeMs,
    };
  };

  const server = createServer((req, res) => {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${cfg.token}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Agent authentication required.' } }));
      return;
    }

    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const send = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(body));
      };

      let payload: any = undefined;
      if (chunks.length) {
        try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* ignore */ }
      }

      if (req.method === 'GET' && path === '/runtime') {
        return send(200, {
          online: true,
          engineVersion: '27.5.1 (local-sandbox)',
          cpus: 4,
          memoryBytes: 8 * 1024 ** 3,
          swarmState: 'active',
          ingressPort: 18080,
          httpsConfigured: true,
          httpsAccess: 'direct',
          ingressRecoveryRequired: false,
          ingressBusy: false,
        });
      }

      if (req.method === 'GET' && path === '/host/metrics') {
        const memTotal = 8 * 1024 ** 3;
        const memUsed = Math.round(memTotal * (0.42 + Math.sin(Date.now() / 6000) * 0.04));
        const diskTotal = 64 * 1024 ** 3;
        const diskUsed = Math.round(16.4 * 1024 ** 3);
        const load1 = Math.max(0.15, jitter(0.95, 0.35, 1));
        return send(200, {
          sampledAt: new Date().toISOString(),
          cpuCount: 4,
          loadAverage1m: load1,
          loadAverage5m: Number((load1 * 0.92).toFixed(2)),
          loadAverage15m: Number((load1 * 0.85).toFixed(2)),
          memoryTotalBytes: memTotal,
          memoryUsedBytes: memUsed,
          memoryFreeBytes: memTotal - memUsed,
          diskTotalBytes: diskTotal,
          diskUsedBytes: diskUsed,
          diskAvailableBytes: diskTotal - diskUsed,
          uptimeSeconds: 14 * 86400 + 6 * 3600 + Math.floor((Date.now() - bootedAt) / 1000),
        });
      }

      if (req.method === 'GET' && path === '/host/docker/usage') {
        return send(200, buildSandboxStorage().usage);
      }

      if (req.method === 'GET' && path === '/host/docker/storage') {
        return send(200, buildSandboxStorage());
      }

      if (req.method === 'GET' && path === '/host/docker/events/stream') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        const now = Date.now();
        for (let i = 11; i >= 0; i--) {
          const ev = makeSandboxEvent(i, now - i * 1800);
          res.write(`id: ${Math.floor(ev.timeMs / 1000)}\ndata: ${JSON.stringify(ev)}\n\n`);
        }
        let tick = 12;
        const streamTimer = setInterval(() => {
          if (res.destroyed || res.writableEnded) return;
          const ev = makeSandboxEvent(tick++, Date.now());
          res.write(`id: ${Math.floor(ev.timeMs / 1000)}\ndata: ${JSON.stringify(ev)}\n\n`);
        }, 2500);
        streamTimer.unref();
        const hbTimer = setInterval(() => {
          if (!res.destroyed && !res.writableEnded) res.write(': heartbeat\n\n');
        }, 15_000);
        hbTimer.unref();
        const close = () => {
          clearInterval(streamTimer);
          clearInterval(hbTimer);
          if (!res.destroyed && !res.writableEnded) res.end();
        };
        req.on('close', close);
        res.on('close', close);
        return;
      }

      if (req.method === 'POST' && path === '/host/docker/prune') {
        return send(200, {
          imagesDeleted: 1,
          containersDeleted: 0,
          buildCacheReclaimedBytes: 210_000_000,
          totalReclaimedBytes: 405_000_000,
          completedAt: new Date().toISOString(),
        });
      }

      if (req.method === 'POST' && path === '/host/exec') {
        const command = String(payload?.command || '');
        return send(200, {
          exitCode: 0,
          output: `[local-sandbox] $ ${command}\nOK (simulated local host command)\n`,
          truncated: false,
          durationMs: 18,
        });
      }

      if (req.method === 'POST' && path === '/services/apply') {
        const svc = payload?.service;
        const type = payload?.type;
        const nextState: 'running' | 'stopped' = type === 'stop' || type === 'destroy' ? 'stopped' : 'running';
        if (svc?.id) states.set(svc.id, nextState);
        return send(200, {
          state: nextState,
          deployedRevision: svc?.revision ?? 1,
          imageDigest: 'sha256:' + 'a'.repeat(64),
          sourceCommit: null,
          messages: [
            `[sandbox] Executed "${type}" for ${svc?.name ?? 'service'}`,
            `[sandbox] Service is now ${nextState}`,
          ],
        });
      }

      const svcMatch = /^\/services\/([0-9a-zA-Z-]+)\/(.+)$/.exec(path);
      if (svcMatch) {
        const [, id, sub] = svcMatch;
        const seed = (parseInt(id!.slice(-6), 36) || 1) % 17;
        const st = states.get(id!) ?? 'running';

        if (req.method === 'GET' && sub === 'state') {
          return send(200, { state: st, runningTasks: st === 'running' ? 1 : 0, desiredTasks: st === 'running' ? 1 : 0 });
        }
        if (req.method === 'GET' && sub === 'containers') {
          return send(200, st === 'running' ? [{ id: id!.replace(/-/g, '').slice(0, 12), name: `panel-app-${id!.slice(0, 8)}.1`, state: 'running' }] : []);
        }
        if (req.method === 'GET' && sub === 'metrics') {
          return send(200, {
            cpuPercent: st === 'running' ? Math.max(0.2, jitter(2.4 + (seed % 5), 1.1, seed)) : 0,
            memoryBytes: st === 'running' ? (64 + seed * 9) * 1024 * 1024 : 0,
            memoryLimitBytes: 512 * 1024 * 1024,
            networkRxBytes: (12 + seed * 3) * 1024 * 1024,
            networkTxBytes: (8 + seed * 2) * 1024 * 1024,
            containers: st === 'running' ? 1 : 0,
            sampledAt: new Date().toISOString(),
            generation: 'sandbox-1',
          });
        }
        if (req.method === 'GET' && sub === 'logs') {
          const ts = new Date().toISOString();
          return send(200, {
            lines: [
              `${ts} [info] sandbox container started (id=${id!.slice(0, 8)})`,
              `${ts} [info] listening on container port — ready to accept requests`,
              `${ts} [http] GET /health 200 1.4ms`,
              `${ts} [http] GET / 200 3.2ms`,
            ],
          });
        }
        if (req.method === 'GET' && sub.startsWith('build-log/')) {
          return send(200, {
            available: true,
            truncated: false,
            text: [
              '#0 building with "default" instance using docker driver',
              '#1 [internal] load build definition from Dockerfile',
              '#2 [stage-1 1/4] FROM node:22-alpine',
              '#3 [stage-1 2/4] WORKDIR /app',
              '#4 [stage-1 3/4] RUN npm ci --omit=dev',
              '#5 [stage-1 4/4] COPY dist ./dist',
              '#6 exporting to image - done in 11.4s',
            ].join('\n'),
          });
        }
        if (req.method === 'GET' && sub === 'database-restore') return send(200, { operation: null });
        if (req.method === 'GET' && sub === 'database-network') return send(200, { network: 'panel-internal', publishedPorts: [] });
        if (req.method === 'POST' && sub === 'exec') {
          return send(200, { exitCode: 0, output: `[sandbox] executed: ${payload?.command ?? ''}\n`, truncated: false, durationMs: 12 });
        }
      }

      if (req.method === 'POST' && path === '/certificates/managed') {
        return send(200, { status: 'active', expiresAt: new Date(Date.now() + 75 * 86400_000).toISOString(), eventsAvailable: false });
      }

      if (req.method === 'POST' && path === '/security/refresh-db') {
        return send(200, {
          updated: true,
          offlineFallback: false,
          scannerVersion: '0.76.2 (sandbox)',
          dbUpdatedAt: new Date().toISOString(),
        });
      }

      if (req.method === 'POST' && path === '/security/scan-image') {
        const image = String(payload?.image || 'alpine:latest');
        const imageDigest = typeof payload?.imageDigest === 'string' && payload.imageDigest ? payload.imageDigest : null;
        const serviceId = String(payload?.serviceId || 'svc');
        setTimeout(() => {
          send(200, generateMockScanResult(serviceId, image, imageDigest));
        }, 280);
        return;
      }

      if (path.startsWith('/compose/')) {
        return send(200, { projects: [], containers: [], services: [], lines: [] });
      }

      return send(404, { error: { code: 'NOT_FOUND', message: `Sandbox mock agent: route ${path} not mocked.` } });
    });
  });

  server.listen(cfg.socketPath, () => {
    chmodSync(cfg.socketPath, 0o600);
    console.log(`[sandbox] Mock Docker agent listening on ${cfg.socketPath}`);
  });
  return server;
}

export function enrichSandboxActivity(store: Store, adminId: string) {
  const nowMs = Date.now();
  const rows = store.db.prepare(`
    SELECT a.id, a.project_id AS projectId, a.service_id AS serviceId, a.type, a.status, a.phase, a.error,
      s.name AS serviceName, s.image AS serviceImage
    FROM actions a
    LEFT JOIN services s ON s.id = a.service_id
    ORDER BY
      CASE a.status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 WHEN 'failed' THEN 2 ELSE 3 END,
      a.id DESC
  `).all() as Array<{
    id: string; projectId: string; serviceId: string; type: string; status: string;
    phase: string; error: string | null; serviceName: string | null; serviceImage: string | null;
  }>;

  const updateAction = store.db.prepare(
    'UPDATE actions SET created_at = ?, updated_at = ?, finished_at = ? WHERE id = ?',
  );
  const countEvents = store.db.prepare('SELECT COUNT(*) AS c FROM action_events WHERE action_id = ?');
  const insertEvent = store.db.prepare(
    'INSERT OR IGNORE INTO action_events (id, action_id, sequence, level, message, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );

  store.db.transaction(() => {
    rows.forEach((row, index) => {
      const offsetMinutes = index < 12
        ? 2 + index * 4
        : index < 60
          ? 50 + (index - 12) * 9
          : 480 + (index - 60) * 16;
      const startMs = nowMs - offsetMinutes * 60_000;
      const durationSec = 7 + ((index * 19) % 78);
      const finishMs = row.status === 'running' || row.status === 'queued' ? null : startMs + durationSec * 1000;
      const createdAt = new Date(startMs).toISOString();
      const finishedAt = finishMs ? new Date(finishMs).toISOString() : null;
      const updatedAt = finishedAt ?? new Date(startMs + 8_000).toISOString();
      updateAction.run(createdAt, updatedAt, finishedAt, row.id);

      const evCount = (countEvents.get(row.id) as { c: number }).c;
      if (evCount <= 1) {
        const img = row.serviceImage ?? 'alpine:latest';
        const steps: Array<{ seq: number; dt: number; level: 'info' | 'warn' | 'error'; msg: string }> = [
          { seq: 2, dt: 1_500, level: 'info', msg: 'Worker claimed the durable deployment job.' },
          { seq: 3, dt: 4_000, level: 'info', msg: `Resolving image ${img} for ${row.serviceName ?? row.serviceId}.` },
        ];
        if (row.status === 'failed') {
          steps.push({ seq: 4, dt: Math.max(5_000, durationSec * 1000), level: 'error', msg: row.error ?? 'Deployment failed during container startup.' });
        } else if (row.status === 'running') {
          steps.push({ seq: 4, dt: 7_000, level: 'info', msg: 'Building image layers and waiting for runtime readiness...' });
        } else {
          steps.push({ seq: 4, dt: Math.max(5_000, durationSec * 1000 - 2_000), level: 'info', msg: `Deployed image: ${img}` });
          steps.push({ seq: 5, dt: Math.max(6_000, durationSec * 1000), level: 'info', msg: 'Service verified healthy and routing updated.' });
        }
        for (const s of steps) {
          insertEvent.run(snowflakeId(), row.id, s.seq, s.level, s.msg, new Date(startMs + s.dt).toISOString());
        }
      }
    });

    // Add realistic variety of recent restart / start / stop operations if not yet present
    const nonDeployCount = (store.db.prepare("SELECT COUNT(*) AS c FROM actions WHERE type != 'deploy'").get() as { c: number }).c;
    if (nonDeployCount < 20) {
      const sampleServices = store.listServices().slice(0, 42);
      const opTypes = ['restart', 'restart', 'stop', 'start', 'restart', 'deploy'] as const;
      const insertAction = store.db.prepare(
        'INSERT INTO actions (id, project_id, service_id, actor_id, type, status, phase, error, created_at, updated_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      sampleServices.forEach((svc, i) => {
        const opType = opTypes[i % opTypes.length]!;
        const isCancelled = i === 11 || i === 29;
        const status = isCancelled ? 'cancelled' : 'succeeded';
        const phase = isCancelled ? 'cancelled' : 'complete';
        const startMs = nowMs - (3 + i * 7) * 60_000;
        const durSec = opType === 'deploy' ? 28 + (i % 25) : 3 + (i % 9);
        const createdAt = new Date(startMs).toISOString();
        const finishedAt = new Date(startMs + durSec * 1000).toISOString();
        const actId = snowflakeId();
        insertAction.run(actId, svc.projectId, svc.id, adminId, opType, status, phase, null, createdAt, finishedAt, finishedAt);
        insertEvent.run(snowflakeId(), actId, 1, 'info', `${opType[0]!.toUpperCase()}${opType.slice(1)} queued for ${svc.name}.`, createdAt);
        insertEvent.run(snowflakeId(), actId, 2, 'info', 'Worker claimed the durable deployment job.', new Date(startMs + 800).toISOString());
        insertEvent.run(
          snowflakeId(),
          actId,
          3,
          isCancelled ? 'warn' : 'info',
          isCancelled ? 'Operation cancelled by operator before execution.' : `${opType[0]!.toUpperCase()}${opType.slice(1)} completed cleanly.`,
          finishedAt,
        );
      });
    }
  }).immediate();
}

const SANDBOX_CVE_TEMPLATES: ReadonlyArray<{
  prefix: string;
  pkg: string;
  type: string;
  installed: string;
  fixed: string | null;
  title: string;
  cvss: number;
  severity: VulnerabilitySeverity;
}> = [
  { prefix: 'CVE-2026-27739', pkg: '@angular/ssr', type: 'npm', installed: '21.1.1', fixed: '21.2.0-rc.1, 21.1.5, 20.3.17, 19.2.21', title: 'Server-side request smuggling and cache poisoning in Angular SSR', cvss: 9.8, severity: 'CRITICAL' },
  { prefix: 'CVE-2025-53014', pkg: 'imagemagick', type: 'deb', installed: '8:6.9.11.60+dfsg-1.6+deb12u2', fixed: '8:6.9.11.60+dfsg-1.6+deb12u4', title: 'Heap-based buffer overflow while decoding crafted TIFF image headers', cvss: 9.4, severity: 'CRITICAL' },
  { prefix: 'CVE-2025-53101', pkg: 'imagemagick', type: 'deb', installed: '8:6.9.11.60+dfsg-1.6+deb12u2', fixed: '8:6.9.11.60+dfsg-1.6+deb12u4', title: 'Stack buffer overflow in ImageMagick format specifier handling', cvss: 9.1, severity: 'CRITICAL' },
  { prefix: 'CVE-2025-57807', pkg: 'imagemagick', type: 'deb', installed: '8:6.9.11.60+dfsg-1.6+deb12u2', fixed: '8:6.9.11.60+dfsg-1.6+deb12u4', title: 'Integer overflow in pixel cache allocation for PSD images', cvss: 9.3, severity: 'CRITICAL' },
  { prefix: 'CVE-2026-23876', pkg: 'imagemagick', type: 'deb', installed: '8:6.9.11.60+dfsg-1.6+deb12u2', fixed: '8:6.9.11.60+dfsg-1.6+deb12u6', title: 'Out-of-bounds write in SVG path rasterizer', cvss: 9.0, severity: 'CRITICAL' },
  { prefix: 'CVE-2026-25897', pkg: 'libssl3', type: 'deb', installed: '3.0.15-1~deb12u1', fixed: '3.0.16-1~deb12u1', title: 'TLS handshake certificate chain verification bypass under specific extensions', cvss: 9.1, severity: 'CRITICAL' },
  { prefix: 'CVE-2026-25898', pkg: 'glibc', type: 'deb', installed: '2.36-9+deb12u7', fixed: '2.36-9+deb12u10', title: 'Memory corruption in iconv ISO-2022-CN-EXT character conversion', cvss: 8.8, severity: 'HIGH' },
  { prefix: 'CVE-2026-25968', pkg: 'libxml2', type: 'deb', installed: '2.9.14+dfsg-1.3~deb12u1', fixed: '2.9.14+dfsg-1.3~deb12u3', title: 'Use-after-free in XPath namespace evaluation', cvss: 8.1, severity: 'HIGH' },
  { prefix: 'CVE-2025-49112', pkg: 'curl', type: 'deb', installed: '7.88.1-10+deb12u7', fixed: '7.88.1-10+deb12u12', title: 'HTTP/2 header parsing heap over-read on malformed continuation frames', cvss: 7.5, severity: 'HIGH' },
  { prefix: 'CVE-2025-48024', pkg: 'zlib1g', type: 'deb', installed: '1:1.2.13.dfsg-1', fixed: '1:1.2.13.dfsg-1+deb12u2', title: 'Deflate stream boundary check flaw on crafted gzip trailer', cvss: 7.4, severity: 'HIGH' },
  { prefix: 'CVE-2026-19402', pkg: 'undici', type: 'npm', installed: '6.19.8', fixed: '6.21.2', title: 'Authorization header leak across cross-origin HTTP redirects', cvss: 7.5, severity: 'HIGH' },
  { prefix: 'CVE-2026-18210', pkg: 'tar', type: 'npm', installed: '6.2.1', fixed: '7.4.3', title: 'Path traversal during archive extraction with hardlink collisions', cvss: 7.8, severity: 'HIGH' },
  { prefix: 'CVE-2025-41209', pkg: 'openssl', type: 'apk', installed: '3.3.2-r0', fixed: '3.3.3-r0', title: 'Timing side-channel in ECDSA signature generation', cvss: 5.9, severity: 'MEDIUM' },
  { prefix: 'CVE-2025-39118', pkg: 'sqlite3', type: 'deb', installed: '3.40.1-2', fixed: '3.40.1-2+deb12u2', title: 'Integer truncation in FTS5 phrase matching query planner', cvss: 5.3, severity: 'MEDIUM' },
  { prefix: 'CVE-2025-36044', pkg: 'libpng16-16', type: 'deb', installed: '1.6.39-2', fixed: null, title: 'Out-of-bounds read when processing malformed palette chunks', cvss: 5.5, severity: 'MEDIUM' },
  { prefix: 'CVE-2025-33019', pkg: 'busybox', type: 'apk', installed: '1.36.1-r29', fixed: '1.36.1-r31', title: 'Arithmetic expansion denial of service in ash shell scripts', cvss: 5.0, severity: 'MEDIUM' },
  { prefix: 'CVE-2024-56171', pkg: 'libexpat1', type: 'deb', installed: '2.5.0-1', fixed: '2.5.0-1+deb12u1', title: 'Exponential entity expansion in external DTD processing', cvss: 6.1, severity: 'MEDIUM' },
  { prefix: 'CVE-2025-29011', pkg: 'ncurses-base', type: 'deb', installed: '6.4-4', fixed: null, title: 'Minor out-of-bounds read in terminfo parser on untrusted entry', cvss: 3.3, severity: 'LOW' },
  { prefix: 'CVE-2025-24810', pkg: 'coreutils', type: 'deb', installed: '9.1-1', fixed: null, title: 'Race condition in recursive permission update on untrusted symlinks', cvss: 3.7, severity: 'LOW' },
  { prefix: 'CVE-2024-44102', pkg: 'libpcre2-8-0', type: 'deb', installed: '10.42-1', fixed: '10.42-1+deb12u1', title: 'Quadratic regex backtracking on nested lookahead assertions', cvss: 3.1, severity: 'LOW' },
  { prefix: 'CVE-2025-11042', pkg: 'tzdata', type: 'deb', installed: '2024a-0+deb12u1', fixed: null, title: 'Historical timezone rule discrepancy in unmaintained zone files', cvss: 2.2, severity: 'UNKNOWN' },
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function generateSyntheticFindings(
  seedKey: string,
  counts: { critical: number; high: number; medium: number; low: number; unknown: number },
  targetOs: string,
): AgentSecurityScanFinding[] {
  const out: AgentSecurityScanFinding[] = [];
  const bySev = new Map<VulnerabilitySeverity, typeof SANDBOX_CVE_TEMPLATES>();
  for (const sev of ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] as const) {
    bySev.set(sev, SANDBOX_CVE_TEMPLATES.filter((t) => t.severity === sev));
  }
  const baseHash = hashString(seedKey);
  const spec: Array<[VulnerabilitySeverity, number]> = [
    ['CRITICAL', counts.critical],
    ['HIGH', counts.high],
    ['MEDIUM', counts.medium],
    ['LOW', counts.low],
    ['UNKNOWN', counts.unknown],
  ];
  let seq = 0;
  for (const [severity, total] of spec) {
    const pool = bySev.get(severity)!;
    for (let i = 0; i < total; i += 1) {
      const tpl = pool[(baseHash + i) % pool.length]!;
      const isBase = i < pool.length;
      const year = 2024 + ((baseHash + i) % 3);
      const num = 10000 + ((baseHash + seq * 37 + i * 13) % 79999);
      const vulnId = isBase ? tpl.prefix : `CVE-${year}-${num}`;
      const hasFix = tpl.fixed !== null ? ((baseHash + i) % 5 !== 0) : ((baseHash + i) % 3 === 0);
      const fixedVersion = hasFix ? (tpl.fixed ?? `${tpl.installed.split('-')[0]}-patched1`) : null;
      out.push({
        severity,
        vulnId,
        pkgName: tpl.pkg,
        pkgType: tpl.type,
        installedVersion: tpl.installed,
        fixedVersion,
        hasFix: Boolean(fixedVersion),
        title: tpl.title,
        primaryUrl: `https://nvd.nist.gov/vuln/detail/${vulnId}`,
        target: tpl.type === 'npm' ? 'app/package-lock.json' : `${targetOs} (${tpl.type})`,
        cvssScore: tpl.cvss,
      });
      seq += 1;
    }
  }
  return out;
}

function generateMockScanResult(serviceId: string, image: string, imageDigest: string | null): AgentSecurityScanResult {
  const h = hashString(`${serviceId}:${image}`);
  const lower = image.toLowerCase();
  const isAlpine = lower.includes('alpine');
  const isEosl = lower.includes('directus') || lower.includes('legacy') || lower.includes('php:8.1') || (h % 23 === 0);
  const osFamily = isAlpine ? 'alpine' : 'debian';
  const osName = isAlpine ? (isEosl ? '3.16.9' : '3.21.3') : (isEosl ? '10.13' : '12.9');
  const isClean = !isEosl && (isAlpine ? (h % 3 !== 0) : (h % 5 === 0));
  const counts = isClean
    ? { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 }
    : {
        critical: isEosl ? 8 + (h % 14) : (h % 7),
        high: isEosl ? 28 + (h % 35) : 4 + (h % 24),
        medium: 8 + (h % 32),
        low: 4 + (h % 18),
        unknown: h % 4,
      };
  const digest = imageDigest ?? (image.includes('@sha256:') ? image : `${image}@sha256:${hashString(image).toString(16).padStart(8, '0').repeat(8)}`);
  return {
    imageRef: image,
    imageDigest: digest,
    scannedRunningImage: true,
    osFamily,
    osName,
    osEosl: isEosl,
    scannerVersion: '0.76.2 (sandbox)',
    dbUpdatedAt: new Date(Date.now() - 18 * 60_000).toISOString(),
    findings: generateSyntheticFindings(`${serviceId}:${image}`, counts, `${osFamily} ${osName}`),
  };
}

export function seedSandboxSecurity(store: Store, securityStore: SecurityStore) {
  const existingCount = (securityStore.db.prepare('SELECT COUNT(*) AS c FROM security_scans').get() as { c: number }).c;
  if (existingCount > 0) return;

  const services = store.listServices();
  const nowMs = Date.now();
  const dbUpdatedAt = new Date(nowMs - 22 * 60_000).toISOString();
  securityStore.recordScannerMeta({
    scannerVersion: '0.76.2 (sandbox)',
    dbUpdatedAt,
    dbRefreshedAt: dbUpdatedAt,
  });

  // Flagship realistic profiles matching real-world dense images + clean + EOSL + unscanned mix
  securityStore.db.transaction(() => {
    services.forEach((svc, idx) => {
    const builtFromSource = isServiceBuiltFromSource(svc);
    const nameLower = svc.name.toLowerCase();
    const imgLower = svc.image.toLowerCase();

    // Leave ~12% unscanned so "Unscanned" filter and "Scan all" have real targets
    if (idx % 9 === 8 && idx > 10) return;

    let osFamily = imgLower.includes('alpine') ? 'alpine' : 'debian';
    let osName = imgLower.includes('alpine') ? '3.21.3' : '12.9';
    let osEosl = false;
    let counts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
    let scannedAgoMinutes = 4 + (idx % 45);
    let imageDigest = svc.imageDigest ?? null;

    if (nameLower === 'erp-web-angular' || idx === 0) {
      // Heavy flagship service with 1,240 findings for testing virtual scroll + CSV export
      counts = { critical: 68, high: 284, medium: 540, low: 296, unknown: 52 };
      scannedAgoMinutes = 5;
      osFamily = 'debian';
      osName = '12.7';
    } else if (nameLower === 'hotel-directus' || nameLower.includes('directus')) {
      counts = { critical: 50, high: 224, medium: 310, low: 92, unknown: 14 };
      osFamily = 'debian';
      osName = '10.13';
      osEosl = true;
      scannedAgoMinutes = 4;
    } else if (nameLower === 'bistro-wordpress' || nameLower === 'student-discourse') {
      counts = { critical: 41, high: 196, medium: 240, low: 88, unknown: 12 };
      scannedAgoMinutes = 6;
    } else if (imgLower.startsWith('ghcr.io/') || nameLower === 'auth-authentik') {
      counts = { critical: 19, high: 94, medium: 128, low: 45, unknown: 6 };
      imageDigest = `${svc.image}@sha256:ffc8fb50a3d898cba5e9ca844ba15bb0193698ed9aa194b3772642a5de6174f2`;
      scannedAgoMinutes = 1;
    } else if (idx % 17 === 3) {
      osFamily = 'alpine';
      osName = '3.16.9';
      osEosl = true;
      counts = { critical: 14, high: 48, medium: 76, low: 22, unknown: 4 };
    } else if (imgLower.includes('alpine') && idx % 3 !== 0) {
      // Clean minimal alpine images
      counts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
    } else if (idx % 4 === 0) {
      // Clean hardened images
      counts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
    } else {
      const h = hashString(svc.id + svc.name);
      counts = {
        critical: h % 5 === 0 ? 1 + (h % 9) : 0,
        high: 2 + (h % 18),
        medium: 6 + (h % 26),
        low: 3 + (h % 14),
        unknown: h % 3,
      };
    }

    const finishedAt = new Date(nowMs - scannedAgoMinutes * 60_000).toISOString();
    const findings = generateSyntheticFindings(`${svc.id}:${svc.image}`, counts, `${osFamily} ${osName}`);
    securityStore.recordCompletedScanDirect({
      serviceId: svc.id,
      projectId: svc.projectId,
      builtFromSource,
      finishedAt,
      result: {
        imageRef: svc.image,
        imageDigest: imageDigest ?? `${svc.image}@sha256:${hashString(svc.image).toString(16).padStart(8, '0').repeat(8)}`,
        scannedRunningImage: svc.state === 'running',
        osFamily,
        osName,
        osEosl,
        scannerVersion: '0.76.2 (sandbox)',
        dbUpdatedAt,
        findings,
      },
    });
    });
  }).immediate();
}

async function seedOnly() {
  const store = new Store(dataDir);
  const securityStore = new SecurityStore(dataDir);
  try {
    const existingAdmin = store.db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY created_at ASC LIMIT 1").get() as { id: string } | undefined;
    const adminId = existingAdmin ? existingAdmin.id : store.setup(SANDBOX_EMAIL, await hashPassword(SANDBOX_PASSWORD)).id;
    const { createdProjects, createdServices } = seedCatalogIntoStore(store, adminId);
    enrichSandboxActivity(store, adminId);
    seedSandboxSecurity(store, securityStore);
    const totalProjects = store.listProjects().length;
    const totalServices = store.listServices().length;
    const totalActions = (store.db.prepare('SELECT COUNT(*) AS c FROM actions').get() as { c: number }).c;
    const totalScans = (securityStore.db.prepare('SELECT COUNT(*) AS c FROM security_scans').get() as { c: number }).c;
    console.log(`[sandbox] Added ${createdProjects} projects & ${createdServices} services (total: ${totalProjects} projects, ${totalServices} services, ${totalActions} actions, ${totalScans} security scans)`);
  } finally {
    securityStore.close();
    store.close();
  }
}

if (process.argv.includes('--seed-only')) {
  await seedOnly();
  process.exit(0);
}

await seedIfEmpty();
{
  const s = new Store(dataDir);
  const sec = new SecurityStore(dataDir);
  try { seedSandboxSecurity(s, sec); }
  finally { sec.close(); s.close(); }
}
function loadLocalCatalogBlueprints(): ServusBlueprintV1[] {
  const publicDir = resolve(root, '../servus-blueprints/blueprints');
  if (existsSync(publicDir)) {
    const dirs = readdirSync(publicDir)
      .filter(name => statSync(join(publicDir, name)).isDirectory())
      .sort();
    const list: ServusBlueprintV1[] = [];
    for (const dir of dirs) {
      const file = join(publicDir, dir, 'blueprint.json');
      if (!existsSync(file)) continue;
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      const { $schema: _ignored, ...clean } = raw;
      list.push(servusBlueprintSchema.parse(clean));
    }
    return list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  const apiCatalogDir = resolve(root, '../servus-api/apps/api/src/templates/catalog');
  if (existsSync(apiCatalogDir)) {
    const files = readdirSync(apiCatalogDir)
      .filter(name => name.endsWith('.json'))
      .sort();
    return files
      .map(file => servusBlueprintSchema.parse(JSON.parse(readFileSync(join(apiCatalogDir, file), 'utf8'))))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  return [];
}

async function startLocalCatalogServer(): Promise<{ url: string; count: number; close: () => void } | undefined> {
  if (process.env.PANEL_TEMPLATES_CATALOG_URL?.trim() || process.env.PANEL_TEMPLATES_API_URL?.trim()) {
    return undefined;
  }
  const initial = loadLocalCatalogBlueprints();
  if (initial.length === 0) return undefined;

  const server = createServer((req, res) => {
    const reqPath = (req.url ?? '/').split('?')[0];
    if (req.method !== 'GET' || (reqPath !== '/catalog.json' && reqPath !== '/api/templates/catalog')) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    const templates = loadLocalCatalogBlueprints();
    const sha256 = computeCatalogSha256(templates);
    const etag = `"${sha256.slice(0, 16)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (req.headers['if-none-match'] === etag) {
      res.statusCode = 304;
      res.end();
      return;
    }
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        schemaVersion: 'servus-catalog/v1',
        catalogVersion: `sandbox-${sha256.slice(0, 8)}`,
        generatedAt: new Date().toISOString(),
        sha256,
        templates,
      }),
    );
  });

  const url = await new Promise<string>((resolveUrl, rejectUrl) => {
    server.once('error', rejectUrl);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        rejectUrl(new Error('Unable to determine local catalog server port.'));
        return;
      }
      resolveUrl(`http://127.0.0.1:${address.port}/catalog.json`);
    });
  });

  return {
    url,
    count: initial.length,
    close: () => server.close(),
  };
}

const mockAgent = startMockAgent();
const localCatalog = await startLocalCatalogServer();

const env = {
  ...process.env,
  PANEL_DATA_DIR: dataDir,
  PANEL_HOST: '127.0.0.1',
  PANEL_PORT: '4180',
  PANEL_ALLOWED_ORIGINS: 'http://127.0.0.1:4181,http://localhost:4181,http://127.0.0.1:4180,http://localhost:4180',
  PANEL_SECURE_COOKIES: 'false',
  PANEL_SERVUS_ACCOUNT_REQUIRED: 'false',
  ...(localCatalog ? { PANEL_TEMPLATES_CATALOG_URL: localCatalog.url } : {}),
};

const children: ChildProcess[] = [];
let stopping = false;

function stop() {
  if (stopping) return;
  stopping = true;
  mockAgent.close();
  localCatalog?.close();
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => { for (const child of children) child.kill('SIGKILL'); process.exit(0); }, 2500).unref();
}

function startChild(label: string, cmd: string, args: string[], cwd = root) {
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  child.stdout?.on('data', chunk => process.stdout.write(`[${label}] ${chunk}`));
  child.stderr?.on('data', chunk => process.stderr.write(`[${label}] ${chunk}`));
  child.on('exit', code => {
    if (!stopping && code) {
      console.error(`[${label}] exited with code ${code}`);
      stop();
    }
  });
}

const tsxBin = join(root, 'node_modules/.bin/tsx');
const viteBin = join(root, 'node_modules/.bin/vite');
startChild('api', tsxBin, ['watch', 'apps/panel/src/server/index.ts']);
startChild('worker', tsxBin, ['watch', 'apps/panel/src/worker/index.ts']);
startChild('web', viteBin, ['--host', '127.0.0.1', '--port', '4181', '--strictPort'], join(root, 'apps/panel'));

process.on('SIGINT', stop);
process.on('SIGTERM', stop);

console.log('\n============================================================');
console.log('  Servus Local Sandbox (Hot-Reload HMR + Mock Docker Agent)');
console.log('  UI (HMR):  http://127.0.0.1:4181');
console.log('  API:       http://127.0.0.1:4180');
if (localCatalog) {
  console.log(`  Catalog:   ${localCatalog.url} (${localCatalog.count} remote blueprints)`);
}
console.log(`  Login:     ${SANDBOX_EMAIL} / ${SANDBOX_PASSWORD}`);
console.log(`  Data dir:  ${dataDir}  (use --reset to wipe & re-seed)`);
console.log('============================================================\n');
