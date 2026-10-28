import { z } from 'zod';
import type { ModelConfig } from '../shared/types.js';
import { DomainError, Store } from './storage.js';

export const modelSchema = z.object({
  id:z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/), label:z.string().min(1).max(120),
  provider:z.enum(['mock','openai','anthropic','gemini']), model:z.string().min(1).max(200), enabled:z.boolean(),
  tier:z.enum(['economical','balanced','coding','reasoning','reviewer']),
  capabilities:z.object({ contextTokens:z.number().int().min(256).max(4000000),maxOutputTokens:z.number().int().min(1).max(128000),streaming:z.boolean(),tools:z.boolean(),images:z.boolean(),reasoning:z.array(z.string().min(1).max(32)).max(12),usage:z.boolean() }).strict(),
  pricing:z.object({inputPerMillion:z.number().finite().min(0).max(10000),outputPerMillion:z.number().finite().min(0).max(10000)}).strict().nullable(),
  latencyMs:z.number().finite().min(0).max(600000),quality:z.number().min(0).max(10),
  credentialEnv:z.string().regex(/^[A-Z][A-Z0-9_]{0,100}(?:API_KEY|TOKEN)$/).optional()
}).strict();
export const routeSchema=z.object({task:z.enum(['routine','general','coding','science']),risk:z.enum(['low','high']),needsTools:z.boolean().default(false),needsImages:z.boolean().default(false),verification:z.boolean().default(false),manualModelId:z.string().optional()}).strict();
export const policySchema=z.object({costWeight:z.number().min(0).max(10),latencyWeight:z.number().min(0).max(10),qualityWeight:z.number().min(0).max(10)}).strict();
export class Registry {
  constructor(readonly store: Store) {
    if (!store.list('models').length) {
      for (const [id,label,tier,quality] of [['mock-alpha','Mock Alpha','economical',5],['mock-beta','Mock Beta','balanced',7],['mock-lead','Mock Lead','reasoning',9],['mock-reviewer','Mock Reviewer','reviewer',8]] as const) {
        store.put<ModelConfig>('models',{ id,label,tier,quality,provider:'mock',model:id,enabled:true,capabilities:{contextTokens:64000,maxOutputTokens:8192,streaming:true,tools:true,images:false,reasoning:[],usage:true},pricing:{inputPerMillion:0,outputPerMillion:0},latencyMs:50 });
      }
    }
  }
  models() { return this.store.list<ModelConfig>('models'); }
  get(id: string) { const model=this.store.require<ModelConfig>('models',id); if (!model.enabled) throw new DomainError(400,'Selected model is disabled'); return model; }
  save(value: unknown) {
    const model=modelSchema.parse(value);
    this.store.put('models',model); return model;
  }
  policy() { return this.store.get<{id:string;value:z.infer<typeof policySchema>}>('settings','routing')?.value ?? {costWeight:1,latencyWeight:0.3,qualityWeight:1}; }
  setPolicy(value: unknown) { const policy=policySchema.parse(value); this.store.put('settings',{id:'routing',value:policy}); return policy; }
  route(raw: unknown) {
    const req=routeSchema.parse(raw); const policy=this.policy();
    const eligible=this.models().filter(m=>m.enabled && (!req.needsTools || m.capabilities.tools) && (!req.needsImages || m.capabilities.images));
    const preferred={routine:'economical',general:'balanced',coding:'coding',science:'reasoning'}[req.task];
    const score=(m:ModelConfig)=>(m.tier===preferred?4:0)+m.quality*policy.qualityWeight-((m.pricing?.inputPerMillion ?? 10000)+(m.pricing?.outputPerMillion ?? 10000))*policy.costWeight-Math.log1p(m.latencyMs/1000)*policy.latencyWeight;
    const model=req.manualModelId ? eligible.find(m=>m.id===req.manualModelId) : eligible.sort((a,b)=>score(b)-score(a)||a.id.localeCompare(b.id))[0];
    if (!model) throw new DomainError(400,'No enabled model satisfies the requested capabilities');
    const reviewer=(req.verification||req.risk==='high') ? eligible.filter(m=>m.id!==model.id).sort((a,b)=>(b.tier==='reviewer'?10:0)+b.quality-((a.tier==='reviewer'?10:0)+a.quality)||a.id.localeCompare(b.id))[0] : undefined;
    if ((req.verification||req.risk==='high')&&!reviewer) throw new DomainError(400,'Independent verification requires a separately configured eligible reviewer');
    return {modelId:model.id,...(reviewer?{reviewerModelId:reviewer.id}:{}),reason:req.manualModelId?'Manual selection; capability and execution safety checks still apply.':`Selected by ${req.task} tier, configured pricing, latency and quality; risk=${req.risk}.`};
  }
}
