// P3 授权票据（纯模块，内存态）：一次性、带 argsHash、5 分钟过期、用户确认后才签发。
// 只负责票据状态机，不执行生图、不落盘；主进程每次启动都是新的空票据表。
// 时间由调用方注入，verify:ai 可用假时钟测过期与重放。

import type { AiGenerateArgs } from './types';
import { hashArgs } from './proposals';

export const TICKET_TTL_MS = 5 * 60_000;

export type ActionTicket = {
  actionId: string;
  sessionId: string;
  messageId: string;
  tool: 'generate';
  args: AiGenerateArgs;
  argsHash: string;
  issuedAt: number;
  expiresAt: number;
  status: 'issued' | 'claimed' | 'consumed' | 'void';
};

export type TicketFail = {
  ok: false;
  code: 'not_found' | 'conflict' | 'invalid_input';
  message: string;
};

export type TicketStore = {
  issue: (input: { sessionId: string; messageId: string; tool: 'generate'; args: AiGenerateArgs }) => { ticket: ActionTicket; replaced: number };
  claim: (actionId: string) => { ok: true; ticket: ActionTicket } | TicketFail;
  complete: (actionId: string, payload: { status: 'ok' | 'error' | 'cancelled'; argsUsed?: AiGenerateArgs }) =>
    { ok: true; ticket: ActionTicket; match: boolean } | TicketFail;
  get: (actionId: string) => ActionTicket | null;
  size: () => number;
};

export function createTicketStore(now: () => number = () => Date.now()): TicketStore {
  const tickets = new Map<string, ActionTicket>();
  let seq = 0;
  const copy = (ticket: ActionTicket): ActionTicket => ({ ...ticket, args: { ...ticket.args } });

  return {
    issue(input) {
      const at = now();
      let replaced = 0;
      // 同一会话同一消息的旧票据作废：重复点「授权」不会留下多张可领取的票。
      for (const ticket of tickets.values()) {
        if (ticket.sessionId === input.sessionId && ticket.messageId === input.messageId && ticket.status === 'issued') {
          ticket.status = 'void';
          replaced += 1;
        }
      }
      seq += 1;
      const actionId = `act_${at.toString(36)}_${seq.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
      const args = { ...input.args };
      const ticket: ActionTicket = {
        actionId,
        sessionId: input.sessionId,
        messageId: input.messageId,
        tool: input.tool,
        args,
        argsHash: hashArgs(args),
        issuedAt: at,
        expiresAt: at + TICKET_TTL_MS,
        status: 'issued'
      };
      tickets.set(actionId, ticket);
      // 简单清理：超过 50 张时丢掉最早的已结算/作废票据，避免内存无限增长。
      if (tickets.size > 50) {
        for (const [id, item] of tickets) {
          if (item.status === 'consumed' || item.status === 'void') { tickets.delete(id); if (tickets.size <= 50) break; }
        }
      }
      return { ticket: copy(ticket), replaced };
    },

    claim(actionId) {
      const ticket = tickets.get(String(actionId || ''));
      if (!ticket) return { ok: false, code: 'not_found', message: '授权票据不存在或已失效，请重新点击授权' };
      if (ticket.status === 'claimed' || ticket.status === 'consumed') {
        return { ok: false, code: 'conflict', message: '授权票据只能用一次，请重新点击授权' };
      }
      if (ticket.status === 'void') return { ok: false, code: 'conflict', message: '授权票据已作废，请重新点击授权' };
      if (now() > ticket.expiresAt) {
        ticket.status = 'void';
        return { ok: false, code: 'conflict', message: '授权票据已过期（5 分钟），请重新点击授权' };
      }
      ticket.status = 'claimed';
      return { ok: true, ticket: copy(ticket) };
    },

    complete(actionId, payload) {
      const ticket = tickets.get(String(actionId || ''));
      if (!ticket) return { ok: false, code: 'not_found', message: '授权票据不存在或已失效' };
      if (ticket.status !== 'claimed') {
        return { ok: false, code: 'conflict', message: ticket.status === 'consumed' ? '这张票据已经回执过了' : '票据还没有领取，不能直接回执' };
      }
      ticket.status = 'consumed';
      // 实际执行用的参数必须与签发时的完全一致；不传 argsUsed 一律按不匹配处理。
      const match = Boolean(payload.argsUsed) && hashArgs(payload.argsUsed as AiGenerateArgs) === ticket.argsHash;
      return { ok: true, ticket: copy(ticket), match };
    },

    get(actionId) {
      const ticket = tickets.get(String(actionId || ''));
      return ticket ? copy(ticket) : null;
    },

    size() { return tickets.size; }
  };
}
