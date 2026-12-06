import type Docker from 'dockerode';
import type { RestoreDatabaseKind, RestoreJournal } from './restore-journal.js';

export interface InspectedContainerMount {
  Type?: string;
  Name?: string;
  Destination?: string;
  RW?: boolean;
}

export function hasVerifiedDatabaseMounts(
  mounts: readonly InspectedContainerMount[] | undefined,
  volumeName: string,
  dataPath: string,
): boolean {
  if (!Array.isArray(mounts) || mounts.length < 1) return false;
  const hasDataMount = mounts.some(
    m => m.Type === 'volume' && m.Name === volumeName && m.Destination === dataPath && m.RW === true,
  );
  if (!hasDataMount) return false;
  if (mounts.length === 1) return true;
  if (dataPath !== '/data/db' || mounts.length !== 2) return false;
  return mounts.every(
    m =>
      (m.Type === 'volume' && m.Name === volumeName && m.Destination === dataPath && m.RW === true) ||
      (m.Type === 'volume' &&
        m.Destination === '/data/configdb' &&
        typeof m.Name === 'string' &&
        /^[a-f0-9]{64}$/.test(m.Name)),
  );
}

/** Verify the committed source volume, whether original or from a previous restore. */
export async function verifyRestoreSourceVolume(options:{docker:Docker;journal:RestoreJournal;serviceId:string;kind:RestoreDatabaseKind;volumeName:string;spec:Docker.ServiceSpec}):Promise<void> {
  const binding=options.journal.validatedVolumeBinding(options.serviceId,options.kind);
  if(options.volumeName!==(binding?.volume_name??`panel-data-${options.serviceId}-database`))throw new Error('Database source volume binding changed.');
  const volume=await options.docker.getVolume(options.volumeName).inspect();
  if(volume.Name!==options.volumeName||volume.Driver!=='local')throw new Error('Database source volume ownership cannot be verified.');
  if(binding){
    if(options.spec.Labels?.['panel.restore.operation']!==binding.operation_id||volume.Labels?.['panel.restore.operation']!==binding.operation_id||volume.Labels?.['panel.restore.service']!==options.serviceId||volume.Labels?.['panel.restore.purpose']!=='candidate')throw new Error('Database source volume ownership cannot be verified.');
  } else {
    if(options.spec.Labels?.['panel.restore.operation']||volume.Labels?.['panel.owner']!=='self-hosted-panel'||volume.Labels?.['panel.service']!==options.serviceId)throw new Error('Database source volume ownership cannot be verified.');
    if(options.kind==='postgres'&&options.spec.Labels?.['panel.postgres-auth']){
      const reservation=options.spec.Labels['panel.volume-reservation'];
      if(!reservation||!/^[a-f0-9]{64}$/.test(reservation)||volume.Labels?.['panel.volume-reservation']!==reservation)throw new Error('Database source volume reservation does not match.');
    }
  }
}

/** Accept stopped historical tasks only when every attachment belongs to the same Swarm service. */
export async function inspectRestoreSourceAttachments(options:{docker:Docker;serviceId:string;volumeName:string;dataPath:string;expectedRunningId?:string}):Promise<Awaited<ReturnType<ReturnType<Docker['getContainer']>['inspect']>>> {
  const serviceName=`panel-app-${options.serviceId}`,items=await options.docker.listContainers({all:true,filters:{volume:[options.volumeName]}});
  let running:Awaited<ReturnType<ReturnType<Docker['getContainer']>['inspect']>>|undefined;
  for(const item of items){
    const info=await options.docker.getContainer(item.Id).inspect();
    if(info.Id!==item.Id||info.Config.Labels?.['panel.owner']!=='self-hosted-panel'||info.Config.Labels?.['panel.service']!==options.serviceId||info.Config.Labels?.['com.docker.swarm.service.name']!==serviceName||!hasVerifiedDatabaseMounts(info.Mounts,options.volumeName,options.dataPath))throw new Error('Database source volume attachments cannot be verified.');
    if(info.State.Running){if(running)throw new Error('More than one source database is running.');running=info;}
  }
  if(!running||(options.expectedRunningId&&running.Id!==options.expectedRunningId))throw new Error('Running source database cannot be verified.');
  return running;
}
