import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { Approval, Artifact, Run, ToolDefinition } from '../shared/types.js';
import { DomainError, Store } from './storage.js';

const filePath=z.string().min(1).max(240).refine(p=>!isAbsolute(p)&&!p.includes(':')&&!p.includes('\0')&&!p.split(/[\\/]/).some(part=>part==='..'||part===''||part==='.'||/[. ]$/.test(part)||/^(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\.|$)/i.test(part)),'Use a relative file path without traversal or Windows device names');
const schemas={
  'workspace.read_file':z.object({path:filePath}).strict(),
  'workspace.write_file':z.object({path:filePath,content:z.string().max(100000)}).strict(),
  'artifact.create':z.object({name:z.string().min(1).max(120),content:z.string().max(100000)}).strict()
};
export const toolDefinitions:ToolDefinition[]=[
  {name:'workspace.read_file',description:'Request human approval to read a UTF-8 file within this room tool workspace.',parameters:{type:'object',properties:{path:{type:'string'}},required:['path'],additionalProperties:false}},
  {name:'workspace.write_file',description:'Request human approval to write a UTF-8 file within this room tool workspace.',parameters:{type:'object',properties:{path:{type:'string'},content:{type:'string'}},required:['path','content'],additionalProperties:false}},
  {name:'artifact.create',description:'Request human approval to save an inspectable text task artifact.',parameters:{type:'object',properties:{name:{type:'string'},content:{type:'string'}},required:['name','content'],additionalProperties:false}}
];
interface ApprovalReview {
  digest: string;
  actor?: { agencyId: string; accountId: string; workspaceId: string; subject: string; deviceId: string };
}

export class ToolBroker {
  constructor(readonly store:Store,readonly root:string) { mkdirSync(root,{recursive:true}); }
  private digest(tool:string,args:Record<string,unknown>) { return createHash('sha256').update(JSON.stringify({tool,args})).digest('hex'); }
  request(run:Run,tool:string,raw:Record<string,unknown>,jobId?:string):Approval {
    run=this.store.require<Run>('runs',run.id);
    if (!Object.hasOwn(schemas,tool)) throw new DomainError(403,'Tool is not permitted');
    if (['cancelled','failed','completed','blocked','interrupted'].includes(run.state)) throw new DomainError(409,'Run is not accepting tool actions');
    const args=schemas[tool as keyof typeof schemas].parse(raw); const digest=this.digest(tool,args);
    const duplicate=this.store.list<Approval>('approvals',{runId:run.id}).find(a=>a.digest===digest && a.jobId===jobId);
    if (duplicate) return duplicate;
    const approval:Approval={id:randomUUID(),roomId:run.roomId,runId:run.id,...(jobId?{jobId}:{}),tool,args,digest,state:'pending',createdAt:new Date().toISOString()};
    this.store.put('approvals',approval); this.store.event('approval.updated',approval,{roomId:run.roomId,runId:run.id}); return approval;
  }
  private safePath(roomId:string,path:string,write:boolean):string {
    const root=resolve(this.root,roomId); mkdirSync(root,{recursive:true});
    if (lstatSync(root).isSymbolicLink()) throw new DomainError(403,'Workspace links are not permitted');
    const target=resolve(root,path); const rel=relative(root,target);
    if (!rel||rel.startsWith(`..${sep}`)||rel==='..'||isAbsolute(rel)) throw new DomainError(403,'Path escapes room workspace');
    let current=root;
    for (const part of rel.split(sep)) {
      current=resolve(current,part);
      if (existsSync(current)){
        const stat=lstatSync(current);
        if(stat.isSymbolicLink()||(stat.isFile()&&stat.nlink>1))throw new DomainError(403,'Workspace links are not permitted');
      }
    }
    if (write) mkdirSync(dirname(target),{recursive:true});
    const parent=realpathSync(dirname(target)); const checked=relative(realpathSync(root),parent);
    if (checked==='..'||checked.startsWith(`..${sep}`)||isAbsolute(checked)) throw new DomainError(403,'Path escapes room workspace');
    return target;
  }
  decide(id:string,decision:'approve'|'deny',review?:ApprovalReview):Approval {
    const approval=this.store.require<Approval>('approvals',id);
    const run=this.store.require<Run>('runs',approval.runId);
    if (approval.state!=='pending') throw new DomainError(409,'Approval was already decided');
    if (approval.digest!==this.digest(approval.tool,approval.args)) throw new DomainError(409,'Approval action changed');
    if (review && review.digest !== approval.digest) throw new DomainError(409, 'Approval action changed. Refresh and review the current request.');
    if (['cancelled','failed','completed','blocked','interrupted'].includes(run.state)) throw new DomainError(409,'Run no longer accepts approvals');
    const scope = { roomId: run.roomId, runId: run.id };
    approval.state = decision === 'approve' ? 'approved' : 'denied';
    if (decision === 'deny') approval.result = 'Human denied this action. Do not repeat it.';
    // Commit the review and make it non-replayable before crossing a tool boundary.
    this.store.tx(() => {
      this.store.put('approvals', approval);
      if (review?.actor) {
        // Keep the owner subject out of room replay and live event delivery.
        this.store.event('security.approval_decided', {
          ...review.actor, ...scope, approvalId: approval.id, decision, digest: approval.digest,
        });
      }
      if (decision === 'deny') this.store.event('approval.updated', approval, scope);
    });
    if (decision === 'deny') return approval;
    try {
      if (approval.tool==='artifact.create') {
        const args=schemas['artifact.create'].parse(approval.args);
        const artifact:Artifact={id:randomUUID(),roomId:run.roomId,runId:run.id,...args,createdAt:new Date().toISOString()};
        this.store.put('artifacts',artifact); this.store.event('artifact.created',artifact,scope); approval.result=`Saved artifact ${artifact.id}: ${artifact.name}`;
      } else if (approval.tool==='workspace.read_file') {
        const args=schemas['workspace.read_file'].parse(approval.args); const target=this.safePath(run.roomId,args.path,false);
        if (lstatSync(target).size>100000) throw new DomainError(400,'File exceeds 100KB tool limit');
        approval.result=readFileSync(target,'utf8');
      } else {
        const args=schemas['workspace.write_file'].parse(approval.args); const target=this.safePath(run.roomId,args.path,true);
        writeFileSync(target,args.content,{encoding:'utf8',flag:'w'}); approval.result=`Wrote ${args.path}`;
      }
      approval.state='executed';
    } catch (error) { approval.state='denied'; approval.result=error instanceof DomainError?error.message:'Tool failed safely; verify the file before requesting another action.'; }
    this.store.put('approvals',approval); this.store.event('approval.updated',approval,scope); return approval;
  }
  recover() {
    this.store.tx(() => {
      for (const a of this.store.approvalsNeedingRecovery()) {
        a.result = a.state === 'approved'
          ? 'Server interrupted during approved action; outcome uncertain. Inspect filesystem before creating a new request.'
          : 'The job did not retain this pending request. No action was taken.';
        a.state = 'denied';
        this.store.put('approvals', a);
        this.store.event('approval.updated', a, { roomId: a.roomId, runId: a.runId });
      }
    });
  }
}
