import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy } from 'lucide-react';
import type { Service } from '../shared/types.js';
import { api } from './api.js';
import { useCopyFeedback } from './clipboard.js';
import { FeatureError } from './feature-ui.js';
import { useHostDomain } from './HostDomainSettings.js';
import { ConfirmDialog } from './ui/index.js';

export function DeployWebhookSettings({service,canWrite}:{service:Service;canWrite:boolean}) {
  const id=useId(),client=useQueryClient(),[reveal,setReveal]=useState<{serviceId:string;path:string;secret:string}|null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const { copiedKey, announcement: copyAnnouncement, copyValue } = useCopyFeedback();
  const hostDomain=useHostDomain();
  const path=`/services/${service.id}/deploy-webhook`,key=['deploy-webhook',service.id];
  const status=useQuery({queryKey:key,queryFn:()=>api<{enabled:boolean;rotatedAt:string|null;requireSignature?:boolean}>(path),enabled:canWrite&&service.source?.type==='git',retry:false});
  const rotate=useMutation({gcTime:0,mutationFn:(serviceId:string)=>api<{path:string;secret:string}>(`/services/${serviceId}/deploy-webhook`,{method:'POST',body:{}}),onMutate:()=>setReveal(null),onSuccess:(value,serviceId)=>{setReveal({...value,serviceId});void client.invalidateQueries({queryKey:['deploy-webhook',serviceId]});}});
  const disable=useMutation({mutationFn:(serviceId:string)=>api(`/services/${serviceId}/deploy-webhook`,{method:'DELETE'}),onSuccess:(_value,serviceId)=>{setConfirmDisable(false);setReveal(null);rotate.reset();void client.invalidateQueries({queryKey:['deploy-webhook',serviceId]});}});
  const setPolicy=useMutation({mutationFn:(requireSignature:boolean)=>api(path,{method:'PATCH',body:{requireSignature}}),onSuccess:()=>{void client.invalidateQueries({queryKey:key});}});
  const busy=rotate.isPending||disable.isPending||setPolicy.isPending;
  const visibleReveal=reveal?.serviceId===service.id?reveal:null;
  const panelOrigin=hostDomain.data?.ready && hostDomain.data.hostname ? `https://${hostDomain.data.hostname}` : window.location.origin;
  const fullWebhookUrl = visibleReveal ? `${panelOrigin}${visibleReveal.path}` : '';
  if(!canWrite||service.source?.type!=='git')return null;
  return <section className="surface details-card" aria-labelledby={`${id}-heading`}>
    <span className="sr-only" role="status" aria-live="polite">{copyAnnouncement}</span>
    <h2 id={`${id}-heading`}>Deployment webhook</h2>
    <p>A valid webhook queues the saved Git configuration. GitHub push events must have a valid signature and match the configured branch.</p>
    <p role="status">{status.isPending?'Checking webhook...':status.error?'Webhook status unavailable':status.data?.enabled?'Webhook enabled':'Webhook disabled'}</p>
    <button className="button" type="button" disabled={busy||status.isPending||!!status.error} onClick={()=>rotate.mutate(service.id)}>{status.data?.enabled?'Rotate webhook secret':'Enable webhook'}</button>{' '}
    {status.data?.enabled?<button className="button" type="button" disabled={busy} onClick={()=>setConfirmDisable(true)}>Disable webhook</button>:null}
    {status.error?<button className="button" type="button" onClick={()=>void status.refetch()}>Retry webhook status</button>:null}
    {status.data?.enabled?<label className="checkbox-row" style={{marginTop:10}}><input type="checkbox" checked={Boolean(status.data.requireSignature)} disabled={busy} onChange={event=>setPolicy.mutate(event.target.checked)}/> Require GitHub HMAC signature (reject unsigned CI triggers)</label>:null}
    {visibleReveal?<div role="status" style={{marginTop:12,display:'grid',gap:10}}>
      <p>Copy these values now. Rotating the secret invalidates the previous URL and GitHub secret.</p>
      <div style={{display:'grid',gap:6}}>
        <label htmlFor={`${id}-webhook-url`}>Payload URL</label>
        <div style={{display:'flex',gap:8,alignItems:'flex-start',flexWrap:'wrap'}}>
          <textarea id={`${id}-webhook-url`} name="webhook-url" style={{flex:'1 1 260px'}} readOnly value={fullWebhookUrl} rows={3} onFocus={event=>event.currentTarget.select()}/>
          <button type="button" className="button button-small" onClick={()=>void copyValue('webhook-url', fullWebhookUrl, 'Webhook URL')}>
            {copiedKey === 'webhook-url' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copiedKey === 'webhook-url' ? 'Copied' : 'Copy URL'}
          </button>
        </div>
      </div>
      <div style={{display:'grid',gap:6}}>
        <label htmlFor={`${id}-webhook-secret`}>GitHub secret</label>
        <div style={{display:'flex',gap:8,alignItems:'flex-start',flexWrap:'wrap'}}>
          <textarea id={`${id}-webhook-secret`} name="webhook-secret" style={{flex:'1 1 260px'}} readOnly value={visibleReveal.secret} rows={2} onFocus={event=>event.currentTarget.select()}/>
          <button type="button" className="button button-small" onClick={()=>void copyValue('webhook-secret', visibleReveal.secret, 'Webhook secret')}>
            {copiedKey === 'webhook-secret' ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copiedKey === 'webhook-secret' ? 'Copied' : 'Copy secret'}
          </button>
        </div>
      </div>
      <p>In GitHub, add a webhook with this URL, JSON content type, the secret above and push events. For other CI systems, POST an empty JSON object with an Idempotency-Key header unless GitHub signature enforcement is enabled.</p>
      <div><button className="button" type="button" onClick={()=>{setReveal(null);rotate.reset();}}>Hide webhook credentials</button></div>
    </div>:null}
    <FeatureError error={status.error||rotate.error||disable.error||setPolicy.error}/>
    <ConfirmDialog
      open={confirmDisable}
      variant="danger"
      title="Disable deployment webhook"
      description="Disable the deployment webhook for this service? Existing GitHub and CI triggers using this URL will stop working immediately."
      confirmLabel="Disable webhook"
      busy={disable.isPending}
      onConfirm={() => disable.mutate(service.id)}
      onClose={() => setConfirmDisable(false)}
    />
  </section>;
}
