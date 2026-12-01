#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { connection, request } from './servus-client.mjs';

const REDACTED = '[REDACTED]';
const SENSITIVE_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, REDACTED],
  [/(\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqp|amqps|sftp|ftps?):\/\/[^:\s/]+:)([^@\s]+)(@)/gi, `$1${REDACTED}$3`],
  [/(\bBearer\s+)([A-Za-z0-9._~+/-]{12,}=*)/gi, `$1${REDACTED}`],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, REDACTED],
  [/\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, REDACTED],
  [/\bsk-[A-Za-z0-9_-]{20,}\b/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\b(?:xox[baprs]-[A-Za-z0-9-]{16,})\b/g, REDACTED],
  [/((?:^|[\s"'`])(?:[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY|CLIENT_SECRET|DATABASE_URL|DSN|COOKIE|SESSION))[A-Z0-9_]*\s*[:=]\s*)([^\s"'`,;]+)/gim, `$1${REDACTED}`],
];
function scrubText(text) {
  let result = text;
  for (const [pattern, replacement] of SENSITIVE_PATTERNS) result = result.replace(pattern, replacement);
  return result;
}
function redactValue(value, parentKey) {
  if (typeof value === 'string') return scrubText(value);
  if (Array.isArray(value)) {
    if (parentKey === 'environment' || parentKey === 'variables') {
      return value.map(item => (item && typeof item === 'object' && !Array.isArray(item) && 'value' in item && item.value !== undefined) ? { ...item, value: REDACTED } : redactValue(item));
    }
    if (parentKey === 'mounts') {
      return value.map(item => (item && typeof item === 'object' && !Array.isArray(item) && 'content' in item && item.content !== undefined) ? redactValue({ ...item, content: REDACTED }) : redactValue(item));
    }
    if (parentKey === 'users') return value.map(() => REDACTED);
    return value.map(item => redactValue(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if ((key === 'basicAuth' || key === 'digestAuth') && entry && typeof entry === 'object' && !Array.isArray(entry)) {
        out[key] = { ...entry, ...(Array.isArray(entry.users) ? { users: entry.users.map(() => REDACTED) } : {}) };
        continue;
      }
      if (['password', 'secret', 'token', 'privateKey', 'accessKeyId', 'secretAccessKey', 'clientSecret', 'refreshToken'].includes(key) && typeof entry === 'string' && entry.length > 0) {
        out[key] = REDACTED;
        continue;
      }
      out[key] = redactValue(entry, key);
    }
    return out;
  }
  return value;
}

export function createMcpServer(config=connection()) {
  const server=new McpServer({name:'servus',version:'0.1.0'});
  const entityId=z.string().regex(/^(?:[1-9][0-9]{14,19}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,'Invalid identifier');
  const read={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true};
  const mutate={readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:true};
  const run=async(path,options={})=>{
    try{return {content:[{type:'text',text:JSON.stringify(redactValue(await request(path,options,config)))}]};}
    catch(error){return {isError:true,content:[{type:'text',text:scrubText(error instanceof Error?error.message:'Request failed')}]};}
  };
  server.registerTool('list_projects',{description:'List the project authorized by this token.',annotations:read},()=>run('/projects'));
  server.registerTool('list_services',{description:'List services in the authorized project.',inputSchema:{projectId:entityId},annotations:read},({projectId})=>run(`/projects/${projectId}/services`));
  server.registerTool('inspect_service',{description:'Read saved service configuration with secrets masked.',inputSchema:{serviceId:entityId},annotations:read},({serviceId})=>run(`/services/${serviceId}`));
  server.registerTool('inspect_action',{description:'Read an action and its events; poll until succeeded or failed.',inputSchema:{actionId:entityId},annotations:read},({actionId})=>run(`/actions/${actionId}`));
  server.registerTool('cancel_action',{description:'Cancel a queued action or request cancellation of an active build.',inputSchema:{actionId:entityId},annotations:mutate},({actionId})=>run(`/actions/${actionId}/cancel`,{method:'POST',body:{}}));
  server.registerTool('read_logs',{description:'Read recent service logs.',inputSchema:{serviceId:entityId},annotations:read},({serviceId})=>run(`/services/${serviceId}/logs`));
  server.registerTool('read_logs_history',{description:'Search and filter archived service logs over 1h, 6h, 24h or 7d.',inputSchema:{serviceId:entityId,window:z.enum(['1h','6h','24h','7d']).default('24h'),q:z.string().max(200).optional(),level:z.enum(['all','error','warn','info']).default('all'),limit:z.number().int().min(1).max(500).default(200)},annotations:read},({serviceId,window,q,level,limit})=>{const params=new URLSearchParams({window,level,limit:String(limit),...(q?{q}:{})});return run(`/services/${serviceId}/logs/history?${params.toString()}`);});
  server.registerTool('read_metrics',{description:'Read current service CPU, memory, network and container count measurements.',inputSchema:{serviceId:entityId},annotations:read},({serviceId})=>run(`/services/${serviceId}/metrics`));
  server.registerTool('read_metrics_history',{description:'Read historical service metrics over 1h, 6h or 24h, including observed collection gaps.',inputSchema:{serviceId:entityId,window:z.enum(['1h','6h','24h']).default('1h')},annotations:read},({serviceId,window})=>run(`/services/${serviceId}/metrics/history?window=${window}`));
  server.registerTool('list_database_backups',{description:'List database backups recorded for a managed database service.',inputSchema:{serviceId:entityId},annotations:read},({serviceId})=>run(`/services/${serviceId}/backups`));
  server.registerTool('create_database_backup',{description:'Queue a manual backup for a deployed managed database. Reuse idempotencyKey on retries.',inputSchema:{serviceId:entityId,idempotencyKey:z.string().min(1).max(128),name:z.string().trim().min(1).max(100).optional()},annotations:mutate},({serviceId,idempotencyKey,name})=>run(`/services/${serviceId}/backups`,{method:'POST',body:name?{name}:{},key:idempotencyKey}));
  server.registerTool('deploy_service',{description:'Deploy saved configuration. May run application migrations. Returns a durable action, not completion. Reuse idempotencyKey when retrying the same request.',inputSchema:{serviceId:entityId,idempotencyKey:z.string().min(1).max(128),forceRebuild:z.boolean().default(false)},annotations:mutate},({serviceId,idempotencyKey,forceRebuild})=>run(`/services/${serviceId}/deploy`,{method:'POST',body:{forceRebuild},key:idempotencyKey}));
  server.registerTool('control_service',{description:'Start, stop or restart the deployed configuration. May interrupt traffic. Reuse idempotencyKey on retries.',inputSchema:{serviceId:entityId,operation:z.enum(['start','stop','restart']),idempotencyKey:z.string().min(1).max(128)},annotations:mutate},({serviceId,operation,idempotencyKey})=>run(`/services/${serviceId}/${operation}`,{method:'POST',body:{},key:idempotencyKey}));
  server.registerTool('list_compose',{description:'List Compose workloads in the authorized project with source contents omitted.',inputSchema:{projectId:entityId},annotations:read},({projectId})=>run(`/projects/${projectId}/compose`));
  server.registerTool('inspect_compose',{description:'Read Compose workload metadata without revealing source contents.',inputSchema:{workloadId:entityId},annotations:read},({workloadId})=>run(`/compose/${workloadId}`));
  server.registerTool('read_compose_actions',{description:'Read Compose action history; poll until the returned deployment action succeeds or fails.',inputSchema:{workloadId:entityId},annotations:read},({workloadId})=>run(`/compose/${workloadId}/actions`));
  server.registerTool('read_compose_logs',{description:'Read recent Compose service logs.',inputSchema:{workloadId:entityId},annotations:read},({workloadId})=>run(`/compose/${workloadId}/logs`));
  server.registerTool('read_compose_metrics',{description:'Read current Compose CPU, memory, network and container count measurements.',inputSchema:{workloadId:entityId},annotations:read},({workloadId})=>run(`/compose/${workloadId}/metrics`));
  server.registerTool('deploy_compose',{description:'Deploy saved Compose configuration. May interrupt traffic. Returns a durable action; poll read_compose_actions. Reuse idempotencyKey when retrying the same request.',inputSchema:{workloadId:entityId,idempotencyKey:z.string().min(1).max(128)},annotations:mutate},({workloadId,idempotencyKey})=>run(`/compose/${workloadId}/deploy`,{method:'POST',body:{},key:idempotencyKey}));
  server.registerTool('control_compose',{description:'Start, stop or restart the deployed Compose configuration. May interrupt traffic. Reuse idempotencyKey on retries.',inputSchema:{workloadId:entityId,operation:z.enum(['start','stop','restart']),idempotencyKey:z.string().min(1).max(128)},annotations:mutate},({workloadId,operation,idempotencyKey})=>run(`/compose/${workloadId}/${operation}`,{method:'POST',body:{},key:idempotencyKey}));
  server.registerTool('create_compose',{description:'Create and deploy a new inline Compose workload in the authorized project. Reuse idempotencyKey on retries.',inputSchema:{projectId:entityId,name:z.string().min(1).max(63),yaml:z.string().min(1).max(262144),idempotencyKey:z.string().min(1).max(128)},annotations:mutate},({projectId,name,yaml,idempotencyKey})=>run(`/projects/${projectId}/compose`,{method:'POST',body:{name,source:{type:'inline',yaml},domains:[]},key:idempotencyKey}));
  server.registerTool('update_compose',{description:'Update an inline Compose workload using optimistic revision locking.',inputSchema:{workloadId:entityId,expectedRevision:z.number().int().positive(),yaml:z.string().min(1).max(262144)},annotations:mutate},({workloadId,expectedRevision,yaml})=>run(`/compose/${workloadId}`,{method:'PATCH',body:{expectedRevision,source:{type:'inline',yaml},domains:[]}}));
  server.registerTool('destroy_compose',{description:'Destroy a Compose workload and its runtime containers. Requires confirm:true and idempotencyKey.',inputSchema:{workloadId:entityId,confirm:z.literal(true),idempotencyKey:z.string().min(1).max(128)},annotations:mutate},({workloadId,confirm,idempotencyKey})=>run(`/compose/${workloadId}/destroy`,{method:'POST',body:{confirm},key:idempotencyKey}));
  server.registerTool('list_project_env',{description:'List shared project environment variables with secret values masked.',inputSchema:{projectId:entityId},annotations:read},({projectId})=>run(`/projects/${projectId}/env`));
  server.registerTool('list_project_scripts',{description:'List saved operational scripts for the authorized project.',inputSchema:{projectId:entityId},annotations:read},({projectId})=>run(`/projects/${projectId}/scripts`));
  server.registerTool('run_project_script',{description:'Execute a saved operational script inside a running service container (bounded 30s timeout).',inputSchema:{projectId:entityId,scriptId:entityId,serviceId:entityId.optional()},annotations:mutate},({projectId,scriptId,serviceId})=>run(`/projects/${projectId}/scripts/${scriptId}/run`,{method:'POST',body:{...(serviceId?{serviceId}:{})}}));
  return server;
}

if(process.argv[1]&&import.meta.url===new URL(process.argv[1],'file:').href){
  try {await createMcpServer().connect(new StdioServerTransport());}
  catch {process.stderr.write('MCP could not start. Check SERVUS_URL and SERVUS_TOKEN.\n');process.exitCode=1;}
}
