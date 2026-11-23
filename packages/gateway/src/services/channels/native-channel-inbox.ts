import { createHash } from 'node:crypto';
import { z } from 'zod';
import { encryptSecret, decryptSecret, type EncryptedSecret } from '../../crypto/secret-box.js';
import type { Database } from '../../db/types.js';
import { ChannelMessageRepository } from '../../db/repositories/channel-message-repository.js';
import { ChannelDeliveryRepository } from '../../db/repositories/channel-delivery-repository.js';
import { ChannelIdentityService, ChannelIdentityError, type TrustedChannelPeer } from './channel-identity-service.js';
import { CopilotRunLedger } from '../agent/run-ledger.js';
import { normalizeFeishuEvent } from '../integrations/feishu-event-normalizer.js';
import { ChannelCommands, parseChannelCommand } from './channel-commands.js';
import { executionControl } from '../agent/execution-control.js';
import { AgentError } from '../agent/types.js';
import { assertChannelRunScope } from './channel-run-scope.js';
import type { TurnInput } from '../agent/run-ledger.js';

const id=z.string().min(1).max(128);
/** Consecutive messages of one chat that become one run (the last one carries the reply). */
export const MAX_CHANNEL_BATCH=10;
/** A merged turn stays within the size of one inbound message. */
const MAX_CHANNEL_BATCH_CHARS=32000;
interface PendingMessage { item:ReturnType<ChannelMessageRepository['candidates']>[number]; text:string }
const messageSchema=z.object({eventId:id,messageId:id,text:z.string().min(1).max(32000)}).strict();
export class ChannelIngressRejection extends Error {}
export class NativeChannelInbox {
  readonly messages:ChannelMessageRepository;
  private readonly authority:ChannelIdentityService;
  constructor(private readonly db:Database,private readonly userId:string,private readonly masterKey:string) {
    this.messages=new ChannelMessageRepository(db,userId);
    this.authority=new ChannelIdentityService(db,userId);
  }
  /** Authenticated SDK context only; never expose this as a public JSON relay. */
  receive(peer:TrustedChannelPeer,raw:unknown) {
    const input=messageSchema.parse(raw);
    if(/^\s*\/pair\b/i.test(input.text))throw new Error('CHANNEL_PAIRING_REQUIRES_SEPARATE_HANDLER');
    let cancelled: string[] = [];
    const received = this.db.transaction(()=>{
      const route=this.authority.records.peerRoute(peer);
      if(!route)throw new ChannelIdentityError();
      const admission=this.authority.admit(route.id,peer);
      const payload=JSON.stringify({peer,text:input.text});
      const digest=createHash('sha256').update(JSON.stringify([route.id,peer.channel,peer.accountId,peer.accountRevision,peer.externalUserId,peer.chatId,peer.chatType,input.text,...(peer.threadId ? [peer.threadId] : [])])).digest('hex');
      const existing=this.messages.duplicates(peer.accountId,input.eventId,input.messageId,peer.chatId).filter(item => {
        if (item.chat_id !== null || item.event_match === 1) return true;
        const old = JSON.parse(decryptSecret(JSON.parse(item.payload_encrypted) as EncryptedSecret,{key:this.masterKey})) as {peer:TrustedChannelPeer};
        return old.peer.chatId === peer.chatId;
      });
      if(existing.length) {
        if(existing.length!==1||existing[0]!.payload_digest!==digest||existing[0]!.message_id!==input.messageId)throw new ChannelIngressRejection('CHANNEL_REPLAY_CONFLICT');
        this.messages.recordEvent(peer.accountId,input.eventId,existing[0]!.id);
        return {id:existing[0]!.id,duplicate:true};
      }
      const stored=this.messages.insert({chatId:peer.chatId,routeId:route.id,accountId:peer.accountId,eventId:input.eventId,messageId:input.messageId,
        encrypted:JSON.stringify(encryptSecret(payload,{key:this.masterKey})),digest,conversationId:admission.conversationId,command:Boolean(parseChannelCommand(input.text))});
      this.messages.recordEvent(peer.accountId,input.eventId,stored.id);
      cancelled=new ChannelCommands(this.db,this.userId,this.masterKey).execute(stored,peer,input.text);
      return {id:stored.id,duplicate:false};
    }).immediate();
    // Abort only after cancellation and its response have committed durably.
    for(const runId of cancelled)executionControl(this.db).active.get(runId)?.controller.abort();
    return received;
  }
  /** Native runtime owns execution/recovery after commit. This worker never replays an adopted run. */
  adoptNext():{status:'idle'|'rejected'}|{status:'adopted';runId:string;messageId:string} {
    return this.db.transaction(()=>{
      for(const item of this.messages.candidates()) {
      let input:{peer:TrustedChannelPeer;text:string};
      let admission:ReturnType<ChannelIdentityService['admit']>;
      try {
        input=JSON.parse(decryptSecret(JSON.parse(item.payload_encrypted) as EncryptedSecret,{key:this.masterKey}));
        admission=this.authority.admit(item.route_id,input.peer);
        if(item.conversation_id && item.conversation_id!==admission.conversationId)throw new ChannelIdentityError();
      } catch { this.messages.reject(item.id); return {status:'rejected'} as const; }
      if(this.messages.busy(admission.conversationId))continue;
      const batch=[{item,text:input.text},...this.followers(item,input.peer,admission.conversationId)];
      for(const member of batch) {
        this.messages.recordChat(member.item.id,input.peer.chatId);
        this.messages.bindConversation(member.item.id,admission.conversationId);
      }
      const modelId=this.authority.records.session(item.route_id,input.peer)?.modelProfileId;
      // Snapshot the explicit choice; an invalid/deleted profile fails in execution with a terminal reply.
      let runId:string;
      try {
        runId=this.admitBatch(admission.conversationId,batch,modelId??undefined);
      } catch(error) {
        const projectRequired=error instanceof AgentError&&error.code==='COPILOT_CONVERSATION_PROJECT_REQUIRED';
        if(!(error instanceof ChannelIdentityError)&&!projectRequired)throw error;
        this.messages.reject(item.id);
        const notice=projectRequired
          ?'当前会话尚未选择项目。请发送 /project 查看并选择项目，然后再发送任务。'
          :'当前对话的权限记录已失效，消息未执行。请发送 /new 开始新对话，旧历史将保留；如仍无法开始，请在 Web 检查渠道绑定。';
        new ChannelDeliveryRepository(this.db,this.userId).enqueue(item.id,'admission_rejected',JSON.stringify(encryptSecret(notice,{key:this.masterKey})));
        return {status:'rejected'} as const;
      }
      // The last message carries the reply (delivery, typing, approvals); earlier ones share its run.
      const last=batch.at(-1)!.item;
      for(const member of batch.slice(0,-1))this.messages.merge(member.item.id);
      this.messages.adopt(last.id,runId);
      return {status:'adopted',runId,messageId:last.id} as const;
      }
      return {status:'idle'} as const;
    }).immediate();
  }
  /** One message keeps the original admission; a batch appends every message to the one run in order. */
  private admitBatch(conversationId:string,batch:PendingMessage[],modelId:string|undefined):string {
    const ledger=new CopilotRunLedger(this.db,this.userId);
    const base={userId:this.userId,conversationId,...(modelId?{modelId}:{})};
    if(batch.length===1)return ledger.admit({...base,userText:batch[0]!.text},16);
    const runId=ledger.admit({...base,userText:batch.map(member=>member.text).join('\n\n'),skipUserMessage:true},16);
    for(const member of batch)ledger.append(runId,{role:'user',kind:'text',content:member.text});
    return runId;
  }
  /**
   * Pending messages queued right behind `first` in the same chat and
   * conversation, from the same sender. Other chats are skipped; a message of
   * this chat that cannot join stops the batch so order is kept.
   */
  private followers(first:PendingMessage['item'],peer:TrustedChannelPeer,conversationId:string):PendingMessage[] {
    const followers:PendingMessage[]=[];
    let length=Array.from(this.decryptText(first)??'').length;
    for(const item of this.messages.candidates()) {
      if(item.rowid<=first.rowid || item.route_id!==first.route_id || item.chat_id!==peer.chatId)continue;
      if(followers.length>=MAX_CHANNEL_BATCH-1)break;
      let stored:{peer:TrustedChannelPeer;text:string};
      try { stored=JSON.parse(decryptSecret(JSON.parse(item.payload_encrypted) as EncryptedSecret,{key:this.masterKey})); } catch { break; }
      if((stored.peer.threadId??'')!==(peer.threadId??''))continue;
      if(item.conversation_id!==conversationId || !samePeer(stored.peer,peer))break;
      length+=Array.from(stored.text).length+2;
      if(length>MAX_CHANNEL_BATCH_CHARS)break;
      followers.push({item,text:stored.text});
    }
    return followers;
  }
  private decryptText(item:PendingMessage['item']):string|undefined {
    try { return (JSON.parse(decryptSecret(JSON.parse(item.payload_encrypted) as EncryptedSecret,{key:this.masterKey})) as {text:string}).text; } catch { return undefined; }
  }
  result(messageId:string,peer:TrustedChannelPeer) {
    const item=this.messages.get(id.parse(messageId)); if(!item)throw new ChannelIdentityError();
    const stored = JSON.parse(decryptSecret(JSON.parse(item.payload_encrypted) as EncryptedSecret,{key:this.masterKey})) as {peer:TrustedChannelPeer};
    if (stored.peer.chatId !== peer.chatId || stored.peer.chatType !== peer.chatType || (stored.peer.threadId ?? '') !== (peer.threadId ?? '')) throw new ChannelIdentityError();
    const admission = this.authority.admit(item.route_id,peer);
    if(item.conversation_id && item.conversation_id!==admission.conversationId)throw new ChannelIdentityError();
    const ledger=new CopilotRunLedger(this.db,this.userId);
    const run=item.run_id?ledger.get(item.run_id):undefined;
    if (run && run.conversation_id !== admission.conversationId) throw new ChannelIdentityError();
    if (run) assertChannelRunScope(this.db, this.userId, JSON.parse(run.input_json) as TurnInput);
    return {messageId:item.id,status:run?.status??item.status,runId:item.run_id,
      messages:run?ledger.log.listRunMessages(run.id):[],pendingActions:run?ledger.log.listPendingActions(run.id):[]};
  }
}

/** Strip the leading "@bot" mention tokens a platform renders into group text. */
function stripBotMention(text: string): string {
  return text.replace(/^(?:@[A-Za-z0-9_]+(?:\s+|$))+/, '').trim();
}

/** The supervisor must fence this handler and derive account/revision from the active SDK connection. */
export function createFeishuNativeIngress(input:{db:Database;userId:string;masterKey:string;accountId:string;accountRevision:number}) {
  const inbox=new NativeChannelInbox(input.db,input.userId,input.masterKey);
  const authority=new ChannelIdentityService(input.db,input.userId);
  return (envelope:unknown,context:{botOpenId:string})=>{
    const event=normalizeFeishuEvent(envelope,{accountId:input.accountId,botOpenId:context.botOpenId,eventType:'im.message.receive_v1'});
    if(event?.kind!=='message') return {status:'ignored'} as const;
    const isGroup=event.chatType==='group';
    if(event.chatType!=='p2p'&&!isGroup) return {status:'ignored'} as const;
    if(isGroup&&event.mentionedBot!==true) return {status:'ignored'} as const;
    const text=isGroup?stripBotMention(event.text):event.text;
    if(!text) return {status:'ignored'} as const;
    const peer:TrustedChannelPeer=isGroup
      ?{channel:'feishu',accountId:input.accountId,accountRevision:input.accountRevision,externalUserId:event.senderOpenId,chatId:event.chatId,chatType:'group',mentionedBot:true}
      :{channel:'feishu',accountId:input.accountId,accountRevision:input.accountRevision,externalUserId:event.senderOpenId,chatId:event.chatId,chatType:'p2p'};
    if (event.threadId) peer.threadId = event.threadId;
    if (peer.channel === 'feishu') peer.replyToMessageId = event.messageId;
    if(/^\s*\/pair\b/i.test(text)) {
      if(isGroup || peer.threadId) return {status:'ignored'} as const;
      const match=/^\/pair ([A-Za-z0-9_-]{43})$/.exec(text.trim());
      if(!match)throw new ChannelIngressRejection('CHANNEL_PAIRING_FORMAT_INVALID');
      const pairing=authority.claimPairing(match[1]!,peer);
      return {status:'pairing_claimed',pairingId:pairing.id} as const;
    }
    return {status:'admitted',...inbox.receive(peer,{eventId:event.eventId,messageId:event.messageId,text})} as const;
  };
}

/** Normalized Telegram message produced by the Telegram transport's event normalizer (A3). */
export interface NativeTelegramMessageEvent {
  kind: 'message';
  /** Transport-scoped dedup id, e.g. `tg:<update_id>`. */
  eventId: string;
  messageId: string;
  chatId: string;
  chatType: 'p2p' | 'group';
  threadId?: string;
  senderId: string;
  text: string;
  /** True when the update explicitly @-mentions the bot (mention entity or /cmd@botname). */
  mentionedBot: boolean;
}

const telegramEventSchema=z.object({
  kind:z.literal('message'),
  eventId:id,
  messageId:id,
  chatId:id,
  chatType:z.enum(['p2p','group']),
  threadId:id.optional(),
  senderId:id,
  text:z.string().min(1).max(32000),
  mentionedBot:z.boolean()
}).strict();

/** The polling supervisor must fence this handler with the active account/revision. */
export function createTelegramNativeIngress(input:{db:Database;userId:string;masterKey:string;accountId:string;accountRevision:number}) {
  const inbox=new NativeChannelInbox(input.db,input.userId,input.masterKey);
  const authority=new ChannelIdentityService(input.db,input.userId);
  return (rawEvent:unknown)=>{
    const parsed=telegramEventSchema.safeParse(rawEvent);
    if(!parsed.success) return {status:'ignored'} as const;
    const event=parsed.data;
    const isGroup=event.chatType==='group';
    if(isGroup&&!event.mentionedBot) return {status:'ignored'} as const;
    const text=isGroup?stripBotMention(event.text):event.text;
    if(!text) return {status:'ignored'} as const;
    const peer:TrustedChannelPeer=isGroup
      ?{channel:'telegram',accountId:input.accountId,accountRevision:input.accountRevision,externalUserId:event.senderId,chatId:event.chatId,chatType:'group',mentionedBot:true}
      :{channel:'telegram',accountId:input.accountId,accountRevision:input.accountRevision,externalUserId:event.senderId,chatId:event.chatId,chatType:'p2p'};
    if (event.threadId) peer.threadId = event.threadId;
    if (peer.channel === 'feishu') peer.replyToMessageId = event.messageId;
    if(/^\s*\/pair\b/i.test(text)) {
      if(isGroup || peer.threadId) return {status:'ignored'} as const;
      const match=/^\/pair ([A-Za-z0-9_-]{43})$/.exec(text.trim());
      if(!match)throw new ChannelIngressRejection('CHANNEL_PAIRING_FORMAT_INVALID');
      const pairing=authority.claimPairing(match[1]!,peer);
      return {status:'pairing_claimed',pairingId:pairing.id} as const;
    }
    return {status:'admitted',...inbox.receive(peer,{eventId:event.eventId,messageId:event.messageId,text})} as const;
  };
}

function samePeer(a:TrustedChannelPeer,b:TrustedChannelPeer):boolean {
  return a.channel===b.channel && a.accountId===b.accountId && a.accountRevision===b.accountRevision
    && a.externalUserId===b.externalUserId && a.chatId===b.chatId && a.chatType===b.chatType && (a.threadId??'')===(b.threadId??'');
}
