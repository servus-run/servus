import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  HOST_FILE_PROVIDER_ARGS,
  HOST_FILE_PROVIDER_LABEL,
  HOST_FILE_PROVIDER_VALUE,
  httpsRouteLabels,
} from '../../src/agent/https-routing.js';
import {
  PANEL_IP_IPV4_REGEX,
  PANEL_IP_IPV6_REGEX,
  ensurePanelDefaultIngress,
  hostRoutingConfiguration,
  installHostCertificateFiles,
  installPanelIpRouteFile,
  panelIpRoutingConfiguration,
  planHostIngress,
  planPanelFileProviderIngress,
  removePanelIpRouteFile,
} from '../../src/agent/host-domain.js';
import { DockerRuntime, INGRESS_NETWORK, INGRESS_SERVICE, OWNER } from '../../src/agent/runtime.js';
import { composeProviderArguments } from '../../src/agent/compose-ingress.js';
import { createAgent, ensureAgentDefaultIngress } from '../../src/agent/app.js';
import { HTTPS_MIGRATION_OPERATION_ID } from '../../src/agent/https-migration-journal.js';
import { inspectHostCertificate } from '../../src/agent/host-certificate.js';
import type { HostCertificate } from '../../src/shared/host-domain.js';

const host='1234567890abcdef.host.servus.run',directories:string[]=[];
afterEach(()=>{for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});});
const temporary=()=>{const value=mkdtempSync(join(tmpdir(),'host-routing-'));directories.push(value);return value;};
let certificate:HostCertificate;
beforeAll(()=>{
  const dir=mkdtempSync(join(tmpdir(),'host-tls-'));
  try {
    execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(dir,'key'),'-out',join(dir,'cert'),'-days','60','-subj',`/CN=${host}`,'-addext',`subjectAltName=DNS:${host},DNS:*.${host}`],{stdio:'ignore'});
    const pem=readFileSync(join(dir,'cert'),'utf8');certificate={hostname:host,certificate:pem,privateKey:readFileSync(join(dir,'key'),'utf8'),expiresAt:new Date(new X509Certificate(pem).validTo).toISOString(),staging:false};
  } finally {rmSync(dir,{recursive:true,force:true});}
});
it('installs a complete TLS pair and reports its wildcard coverage without exposing the key',()=>{
  const dir=temporary();installHostCertificateFiles(dir,certificate);
  expect(inspectHostCertificate(dir,`project-app.${host}`)).toMatchObject({status:'active',expiresAt:certificate.expiresAt});
  expect(inspectHostCertificate(dir,'custom.example.test')).toBeUndefined();
  const key=readdirSync(join(dir,'host-domain','tls')).find(name=>name.endsWith('.key'))!;
  expect(statSync(join(dir,'host-domain','tls',key)).mode&0o777).toBe(0o600);
  const previous=readFileSync(join(dir,'host-domain','dynamic','host.yaml'),'utf8');
  expect(readdirSync(join(dir,'host-domain','dynamic'))).toEqual(['host.yaml']);
  expect(JSON.parse(previous)).toEqual(hostRoutingConfiguration(host,new X509Certificate(certificate.certificate).fingerprint256.replaceAll(':','').toLowerCase()));
  expect(()=>installHostCertificateFiles(dir,{...certificate,hostname:'abcdef1234567890.host.servus.run'})).toThrow();
  expect(readFileSync(join(dir,'host-domain','dynamic','host.yaml'),'utf8')).toBe(previous);
});
it('rejects a symlinked certificate directory before writing through it',()=>{
  const dir=temporary(),external=temporary();symlinkSync(external,join(dir,'host-domain'));
  expect(()=>installHostCertificateFiles(dir,certificate)).toThrow('not trusted');expect(readdirSync(external)).toEqual([]);
});
it('adds a file provider idempotently and rejects foreign mounts or provider settings',()=>{
  const spec={Labels:{'panel.owner':'self-hosted-panel','panel.https':'servus-acme-v1'},Mode:{Replicated:{Replicas:1}},TaskTemplate:{ContainerSpec:{Image:'traefik',Args:['--entrypoints.web.address=:8080','--entrypoints.websecure.address=:8443','--certificatesresolvers.servus.acme.storage=/letsencrypt/acme.json','--certificatesresolvers.servus.acme.httpchallenge.entrypoint=web'],Mounts:[{Type:'volume',Source:'servus-acme',Target:'/letsencrypt'}]}},EndpointSpec:{Ports:[{Protocol:'tcp',PublishedPort:443,TargetPort:8443,PublishMode:'host'}]}} as import('dockerode').ServiceSpec;
  const original=structuredClone(spec),target=planHostIngress(spec,'/var/lib/servus',host);expect(spec).toEqual(original);expect(planHostIngress(target,'/var/lib/servus',host)).toEqual(target);
  const foreign=structuredClone(target);foreign.Labels!['panel.host-domain']='abcdef1234567890.host.servus.run';expect(()=>planHostIngress(foreign,'/var/lib/servus',host)).toThrow();
  const custom=structuredClone(spec);custom.TaskTemplate!.ContainerSpec!.Args!.push('--providers.file.filename=/other.json');expect(()=>planHostIngress(custom,'/var/lib/servus',host)).toThrow();
  const config=hostRoutingConfiguration(host,'a'.repeat(64));expect(config.http.routers['servus-host-https'].rule).toBe(`Host(\`${host}\`)`);expect(config.http.routers['servus-host-https'].rule).not.toContain('*');
});
it('uses the installed wildcard certificate instead of creating an ACME order for each app',()=>{
  const labels=httpsRouteLabels('64150ff3-fc4c-4c33-b79a-4821482be3c1',0,`project-app.${host}`,80,true);
  expect(Object.keys(labels).some(key=>key.endsWith('.tls.certresolver'))).toBe(false);
  expect(Object.values(labels)).toContain('true');
});

it('builds default port-80 IP routing that matches only literal IPv4 and IPv6 hosts and coexists with host.yaml',()=>{
  const ipv4=new RegExp(PANEL_IP_IPV4_REGEX),ipv6=new RegExp(PANEL_IP_IPV6_REGEX);
  for(const valid of ['132.243.242.194','10.0.0.1','192.168.1.1','0.0.0.0','255.255.255.255'])expect(ipv4.test(valid)).toBe(true);
  for(const invalid of ['999.999.999.999','132.243.242.256','01.02.03.04','132.243.242.01','00.0.0.1','1.2.3','1.2.3.4.5','132.243.242.194.nip.io','app.example.com',host,'localhost'])expect(ipv4.test(invalid)).toBe(false);
  for(const valid of ['2001:db8::1','[2001:db8::1]','::1','[::1]','fe80::1','::','[::]','::ffff:132.243.242.194','[::ffff:132.243.242.194]','2001:0db8:85a3:0000:0000:8a2e:0370:7334'])expect(ipv6.test(valid)).toBe(true);
  for(const invalid of ['[2001:db8::1','2001:db8::1]','[::1','::1]',':::','1::2::3','gggg::1','::ffff:999.0.0.1','app.example.com',host,'localhost','132.243.242.194'])expect(ipv6.test(invalid)).toBe(false);
  const ipConfig=panelIpRoutingConfiguration(),hostConfig=hostRoutingConfiguration(host,'a'.repeat(64));
  expect(ipConfig.http.routers['servus-panel-ip-http']).toMatchObject({entryPoints:['web'],priority:1,service:'servus-panel-ip'});
  expect(ipConfig.http.services['servus-panel-ip'].loadBalancer).toEqual({passHostHeader:true,servers:[{url:'http://servus-panel-api:4180'}]});
  expect(Object.keys(ipConfig.http.routers).filter(name=>name in hostConfig.http.routers)).toEqual([]);
  expect(Object.keys(ipConfig.http.services).filter(name=>name in hostConfig.http.services)).toEqual([]);
  const dir=temporary();
  installPanelIpRouteFile(dir);
  installPanelIpRouteFile(dir);
  const routeFile=join(dir,'host-domain','dynamic','panel-ip.yaml');
  expect(statSync(routeFile).mode&0o777).toBe(0o600);
  // Weakened permissions are atomically rewritten back to 0600 on the next pass.
  chmodSync(routeFile,0o644);
  installPanelIpRouteFile(dir);
  expect(statSync(routeFile).mode&0o777).toBe(0o600);
  installHostCertificateFiles(dir,certificate);
  expect(readdirSync(join(dir,'host-domain','dynamic')).sort()).toEqual(['host.yaml','panel-ip.yaml']);
  removePanelIpRouteFile(dir);
  expect(readdirSync(join(dir,'host-domain','dynamic'))).toEqual(['host.yaml']);
});

it('fails closed on dangling or active symlinks when installing or removing panel-ip.yaml',()=>{
  const dir=temporary();
  symlinkSync(join(dir,'nonexistent-target'),join(dir,'host-domain'));
  expect(()=>installPanelIpRouteFile(dir)).toThrow('not trusted');
  expect(()=>removePanelIpRouteFile(dir)).toThrow('not trusted');

  const dir2=temporary();
  mkdirSync(join(dir2,'host-domain'),{mode:0o700});
  mkdirSync(join(dir2,'host-domain','dynamic'),{mode:0o700});
  symlinkSync(join(dir2,'missing-route'),join(dir2,'host-domain','dynamic','panel-ip.yaml'));
  expect(()=>installPanelIpRouteFile(dir2)).toThrow('not trusted');
  expect(()=>removePanelIpRouteFile(dir2)).toThrow('not trusted');
});

it('plans the file provider on HTTP-only ingress and hands off cleanly to host-domain HTTPS ingress',()=>{
  const httpSpec={Labels:{'panel.owner':'self-hosted-panel'},Mode:{Replicated:{Replicas:1}},TaskTemplate:{ContainerSpec:{Image:'traefik:3.7.13',Args:['--entrypoints.web.address=:8080'],Mounts:[{Type:'bind',Source:'/var/run/docker.sock',Target:'/var/run/docker.sock',ReadOnly:true}]}},EndpointSpec:{Ports:[{Protocol:'tcp',PublishedPort:80,TargetPort:8080,PublishMode:'host'}]}} as import('dockerode').ServiceSpec;
  const planned=planPanelFileProviderIngress(httpSpec,'/var/lib/servus');
  expect(planned.Labels?.[HOST_FILE_PROVIDER_LABEL]).toBe(HOST_FILE_PROVIDER_VALUE);
  expect(planned.TaskTemplate?.ContainerSpec?.Args).toEqual(['--entrypoints.web.address=:8080',...HOST_FILE_PROVIDER_ARGS]);
  expect(planned.TaskTemplate?.ContainerSpec?.Mounts).toContainEqual({Type:'bind',Source:'/var/lib/servus/host-domain',Target:'/servus-host',ReadOnly:true});
  expect(planPanelFileProviderIngress(planned,'/var/lib/servus')).toEqual(planned);
  // Hand-off to HTTPS host-domain configuration recognizes the owned file provider without error.
  const upgradedHttps=structuredClone(planned);
  upgradedHttps.Labels={...upgradedHttps.Labels,'panel.https':'servus-acme-v1'};
  upgradedHttps.TaskTemplate!.ContainerSpec!.Args=['--entrypoints.web.address=:8080','--entrypoints.websecure.address=:8443','--certificatesresolvers.servus.acme.storage=/letsencrypt/acme.json','--certificatesresolvers.servus.acme.httpchallenge.entrypoint=web',...HOST_FILE_PROVIDER_ARGS];
  upgradedHttps.TaskTemplate!.ContainerSpec!.Mounts!.push({Type:'volume',Source:'servus-acme',Target:'/letsencrypt',ReadOnly:false});
  upgradedHttps.EndpointSpec!.Ports!.push({Protocol:'tcp',PublishedPort:443,TargetPort:8443,PublishMode:'host'});
  const withHost=planHostIngress(upgradedHttps,'/var/lib/servus',host);
  expect(withHost.Labels?.['panel.host-domain']).toBe(host);
  expect(planPanelFileProviderIngress(withHost,'/var/lib/servus')).toEqual(withHost);
  // Rejects unlabelled pre-existing file provider or foreign mount.
  const unlabelled=structuredClone(planned);delete unlabelled.Labels![HOST_FILE_PROVIDER_LABEL];
  expect(()=>planPanelFileProviderIngress(unlabelled,'/var/lib/servus')).toThrow('ownership');
  const foreignMount=structuredClone(planned);foreignMount.TaskTemplate!.ContainerSpec!.Mounts![1]!.Source='/other/host-domain';
  expect(()=>planPanelFileProviderIngress(foreignMount,'/var/lib/servus')).toThrow('another configuration');
});

function mockDefaultIngressRuntime(options:{dataDir:string;ingressPort?:number;hostIp?:string;existingSpec?:import('dockerode').ServiceSpec|null;selfError?:unknown;apiConnected?:boolean}) {
  const runtime=new DockerRuntime('/unused',options.ingressPort??80,'traefik:3.7.13',options.dataDir);
  const client=runtime.docker as any;
  let serviceSpec=options.existingSpec===undefined?null:structuredClone(options.existingSpec);
  let version=3;
  let connected=options.apiConnected??false;
  const connect=vi.fn(async()=>{connected=true;});
  const update=vi.fn(async(spec:any)=>{
    const {version:_v,...rest}=spec;
    serviceSpec=structuredClone(rest);
    version+=1;
  });
  const ensureInfrastructure=vi.spyOn(runtime,'ensureInfrastructure').mockResolvedValue();
  client.getContainer=vi.fn((id:string)=>({
    inspect:async()=>{
      if(id==='api-id') {
        return {
          Id:'api-id',
          State:{Running:true},
          Config:{Labels:{'com.docker.compose.project':'servus','com.docker.compose.service':'api'}},
          Mounts:[{Type:'bind',Source:options.dataDir,Destination:options.dataDir}],
          HostConfig:{PortBindings:{'4180/tcp':[{HostIp:options.hostIp??'0.0.0.0',HostPort:'4180'}]}},
          NetworkSettings:{Networks:connected?{[INGRESS_NETWORK]:{NetworkID:'net-1',Aliases:['servus-panel-api']}}:{}},
        };
      }
      if(options.selfError)throw options.selfError;
      return {
        Id:'agent-id',
        State:{Running:true},
        Config:{Labels:{'com.docker.compose.project':'servus','com.docker.compose.service':'agent'}},
        Mounts:[{Type:'bind',Source:options.dataDir,Destination:options.dataDir}],
      };
    },
  }));
  client.listContainers=vi.fn(async()=>[{Id:'api-id'}]);
  client.getNetwork=vi.fn(()=>({
    inspect:async()=>({Id:'net-1',Driver:'overlay',Attachable:true,Labels:{'panel.owner':OWNER}}),
    connect,
  }));
  client.getService=vi.fn((name:string)=>{
    if(name!==INGRESS_SERVICE)throw new Error(`Unexpected service ${name}`);
    return {
      inspect:async()=>{
        if(!serviceSpec)throw Object.assign(new Error('not found'),{statusCode:404});
        return {Spec:structuredClone(serviceSpec),Version:{Index:version}};
      },
      update,
    };
  });
  return {runtime,connect,update,ensureInfrastructure,getSpec:()=>serviceSpec};
}

it('bootstraps and upgrades default port-80 panel ingress while respecting loopback, custom ports, and errors',async()=>{
  // 1. Fresh public port-80 install creates ingress with hostFileProvider in one call and attaches API.
  const dir1=temporary();
  const fresh=mockDefaultIngressRuntime({dataDir:dir1,ingressPort:80,hostIp:'0.0.0.0',existingSpec:null});
  expect(await ensurePanelDefaultIngress(fresh.runtime)).toBe(true);
  expect(existsSync(join(dir1,'host-domain','dynamic','panel-ip.yaml'))).toBe(true);
  expect(fresh.ensureInfrastructure).toHaveBeenCalledWith({hostFileProvider:true});
  expect(fresh.connect).toHaveBeenCalledWith({Container:'api-id',EndpointConfig:{Aliases:['servus-panel-api']}});

  // 2. Existing stock HTTP ingress merges Compose, refresh, restart policy, and file provider into a single update.
  const dir2=temporary();
  const stockSpec={
    Name:INGRESS_SERVICE,
    Labels:{'panel.owner':OWNER},
    Mode:{Replicated:{Replicas:1}},
    TaskTemplate:{
      RestartPolicy:{Condition:'on-failure'},
      ContainerSpec:{
        Image:'traefik:3.7.13',
        Args:['--providers.swarm.endpoint=unix:///var/run/docker.sock','--providers.swarm.exposedbydefault=false','--providers.swarm.network=panel-ingress','--entrypoints.web.address=:8080','--api.dashboard=false','--log.level=WARN'],
        Mounts:[{Type:'bind',Source:'/var/run/docker.sock',Target:'/var/run/docker.sock',ReadOnly:true}],
      },
    },
    EndpointSpec:{Ports:[{Protocol:'tcp',PublishedPort:80,TargetPort:8080,PublishMode:'host'}]},
  } as import('dockerode').ServiceSpec;
  const upgrade=mockDefaultIngressRuntime({dataDir:dir2,ingressPort:80,hostIp:'0.0.0.0',existingSpec:stockSpec});
  expect(await ensurePanelDefaultIngress(upgrade.runtime)).toBe(true);
  expect(upgrade.update).toHaveBeenCalledTimes(1);
  expect(upgrade.ensureInfrastructure).not.toHaveBeenCalled();
  const updated=upgrade.getSpec()!;
  expect(updated.Labels?.[HOST_FILE_PROVIDER_LABEL]).toBe(HOST_FILE_PROVIDER_VALUE);
  expect(updated.TaskTemplate?.RestartPolicy?.Condition).toBe('any');
  const upgradedArgs=updated.TaskTemplate && 'ContainerSpec' in updated.TaskTemplate ? updated.TaskTemplate.ContainerSpec?.Args ?? [] : [];
  for(const arg of composeProviderArguments)expect(upgradedArgs).toContain(arg);
  expect(upgradedArgs).toContain('--providers.swarm.refreshSeconds=2');
  expect(upgradedArgs.slice(-2)).toEqual([...HOST_FILE_PROVIDER_ARGS]);
  // Second pass is idempotent and performs no additional Swarm service update.
  expect(await ensurePanelDefaultIngress(upgrade.runtime)).toBe(true);
  expect(upgrade.update).toHaveBeenCalledTimes(1);

  // 3. Loopback bind removes stale panel-ip.yaml without touching ingress, but still connects API if host-domain is active.
  const dir3=temporary();
  installPanelIpRouteFile(dir3);
  const loopback=mockDefaultIngressRuntime({dataDir:dir3,ingressPort:80,hostIp:'127.0.0.1',existingSpec:null});
  expect(await ensurePanelDefaultIngress(loopback.runtime)).toBe(false);
  expect(existsSync(join(dir3,'host-domain','dynamic','panel-ip.yaml'))).toBe(false);
  expect(loopback.ensureInfrastructure).not.toHaveBeenCalled();
  expect(loopback.connect).not.toHaveBeenCalled();
  writeFileSync(join(dir3,'host-domain','active.json'),JSON.stringify({hostname:host}),{mode:0o600});
  expect(await ensurePanelDefaultIngress(loopback.runtime)).toBe(true);
  expect(loopback.connect).toHaveBeenCalledTimes(1);

  // 4. Custom non-80 ingress port disables panel-ip.yaml even on public bind.
  const dir4=temporary();
  installPanelIpRouteFile(dir4);
  const customPort=mockDefaultIngressRuntime({dataDir:dir4,ingressPort:18080,hostIp:'0.0.0.0',existingSpec:null});
  expect(await ensurePanelDefaultIngress(customPort.runtime)).toBe(false);
  expect(existsSync(join(dir4,'host-domain','dynamic','panel-ip.yaml'))).toBe(false);
  expect(customPort.ensureInfrastructure).not.toHaveBeenCalled();

  // 5. Missing container (404) exits cleanly as non-container dev; transient Docker errors rethrow for retry.
  const dir5=temporary();
  const nonContainer=mockDefaultIngressRuntime({dataDir:dir5,selfError:Object.assign(new Error('no such container'),{statusCode:404})});
  expect(await ensurePanelDefaultIngress(nonContainer.runtime)).toBe(false);
  const transient=mockDefaultIngressRuntime({dataDir:dir5,selfError:Object.assign(new Error('daemon restarting'),{statusCode:500})});
  await expect(ensurePanelDefaultIngress(transient.runtime)).rejects.toThrow('daemon restarting');
});

it('guards createAgent.ensureDefaultIngress against unresolved ingress recovery and active operations',async()=>{
  // Unresolved/corrupted HTTPS migration record stops boot ingress mutation cleanly ('done').
  const dirRecovery=temporary();
  const db1=new Database(join(dirRecovery,'agent.sqlite'));
  db1.exec("CREATE TABLE operations (id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, state TEXT NOT NULL, response TEXT, updated_at TEXT NOT NULL, previous_spec TEXT, previous_recorded INTEGER NOT NULL DEFAULT 0, target_spec TEXT, operation_stage TEXT NOT NULL DEFAULT 'applying', previous_error TEXT, service_id TEXT)");
  db1.prepare("INSERT INTO operations (id,request_hash,state,response,updated_at) VALUES (?,?,?,?,?)").run(HTTPS_MIGRATION_OPERATION_ID,'bad-hash','running','{}',new Date().toISOString());
  db1.close();
  const m1=mockDefaultIngressRuntime({dataDir:dirRecovery,ingressPort:80,hostIp:'0.0.0.0',existingSpec:null});
  const agent1=await createAgent({dataDir:dirRecovery,token:'test-token',socketPath:'/unused',dockerSocket:'/unused',ingressPort:80,ingressImage:'traefik:3.7.13'},m1.runtime);
  try {
    expect(await ensureAgentDefaultIngress(agent1)).toBe('done');
    expect(m1.runtime.docker.getContainer).not.toHaveBeenCalled();
    expect(m1.ensureInfrastructure).not.toHaveBeenCalled();
  } finally {await agent1.close();}

  // Running service operation defers default ingress reconciliation ('retry').
  const dirBusy=temporary();
  const db2=new Database(join(dirBusy,'agent.sqlite'));
  db2.exec("CREATE TABLE operations (id TEXT PRIMARY KEY, request_hash TEXT NOT NULL, state TEXT NOT NULL, response TEXT, updated_at TEXT NOT NULL, previous_spec TEXT, previous_recorded INTEGER NOT NULL DEFAULT 0, target_spec TEXT, operation_stage TEXT NOT NULL DEFAULT 'applying', previous_error TEXT, service_id TEXT)");
  db2.prepare("INSERT INTO operations (id,request_hash,state,response,updated_at) VALUES (?,?,?,?,?)").run('11111111-1111-4111-8111-111111111111','op-hash','running',null,new Date().toISOString());
  db2.close();
  const m2=mockDefaultIngressRuntime({dataDir:dirBusy,ingressPort:80,hostIp:'0.0.0.0',existingSpec:null});
  const agent2=await createAgent({dataDir:dirBusy,token:'test-token',socketPath:'/unused',dockerSocket:'/unused',ingressPort:80,ingressImage:'traefik:3.7.13'},m2.runtime);
  try {
    expect(await ensureAgentDefaultIngress(agent2)).toBe('retry');
    expect(m2.runtime.docker.getContainer).not.toHaveBeenCalled();
    expect(m2.ensureInfrastructure).not.toHaveBeenCalled();
  } finally {await agent2.close();}
});
