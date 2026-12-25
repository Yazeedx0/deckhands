import { transaction, type Database } from './database.ts';
import type { EventLog } from './events.ts';

export type NewMessage = { id: string; chat: string; from: string; to: string; text: string; /** What Claude Code runs, if this is a command of the owner such as /compact. */ command?: string | null };
export type Message = NewMessage & { command: string | null; seq: number; state: 'waiting' | 'read' | 'failed'; createdAt: string };

const columns = 'seq, id, chat, sender AS "from", recipient AS "to", text, command, state, created_at AS createdAt';

/** Messages are saved here before anything else happens to them. */
export class MessageStore {
  readonly #db: Database;
  readonly #events: EventLog;
  readonly #clean: (text: string) => string;
  /** clean: removes secrets before anything is saved. */
  constructor(db: Database, events: EventLog, clean = (text: string) => text) {
    this.#db = db; this.#events = events; this.#clean = clean;
  }

  save(message: NewMessage): Message {
    const { id, chat, from, to } = message;
    const text = this.#clean(message.text);
    const command = message.command ? this.#clean(message.command) : null;
    const saved = transaction(this.#db, () => {
      const isNew = this.#db.prepare(
        `INSERT INTO messages (id, chat, sender, recipient, text, command, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO NOTHING`,
      ).run(id, chat, from, to, text, command, new Date().toISOString()).changes === 1;
      const message = this.get(id)!;
      if (isNew) this.#events.publish('message', message);
      return message;
    });
    if (saved.chat !== chat || saved.from !== from || saved.to !== to || saved.text !== text) {
      throw new Error(`Message ID ${id} is already used by a different message`);
    }
    return saved;
  }

  /** Also finds a deleted one, which has no text any more. */
  get(id: string): Message | undefined {
    return this.#db.prepare(`SELECT ${columns} FROM messages WHERE id = ?`).get(id) as Message | undefined;
  }

  inChat(chat: string): Message[] {
    return this.#db.prepare(`SELECT ${columns} FROM messages WHERE chat = ? AND deleted = 0 ORDER BY seq`).all(chat) as Message[];
  }

  /** Everything sent to one person or agent, from every chat, newest first. */
  inbox(recipient: string): Message[] {
    return this.#db.prepare(`SELECT ${columns} FROM messages WHERE recipient = ? AND deleted = 0 ORDER BY seq DESC`).all(recipient) as Message[];
  }

  /** Unread messages per chat. Chats with none are left out. */
  unread(recipient: string): Record<string, number> {
    const rows = this.#db.prepare(
      `SELECT chat, count(*) AS count FROM messages WHERE recipient = ? AND state = 'waiting' AND deleted = 0 GROUP BY chat`,
    ).all(recipient) as { chat: string; count: number }[];
    return Object.fromEntries(rows.map(({ chat, count }) => [chat, count]));
  }

  /** The reader has seen these messages. IDs of anyone else's messages are ignored. */
  markRead(recipient: string, ids: string[]): void {
    transaction(this.#db, () => { for (const id of ids) if (this.get(id)?.to === recipient) this.confirmRead(id); });
  }

  hasRead(agent: string): boolean {
    return this.#db.prepare(`SELECT 1 FROM messages WHERE recipient = ? AND state = 'read' LIMIT 1`).get(agent) !== undefined;
  }

  /** Whether the agent wrote to the owner in this chat after a message, even if the owner deleted it again. */
  hasAnswered(agent: string, { chat, seq }: Message): boolean {
    return this.#db.prepare(`SELECT 1 FROM messages WHERE chat = ? AND sender = ? AND recipient = 'owner' AND seq > ? LIMIT 1`).get(chat, agent, seq) !== undefined;
  }

  /** Removes these messages for everyone, and returns them as they were. One that nobody has read yet is never delivered. */
  delete(ids: string[]): Message[] {
    return transaction(this.#db, () => ids.flatMap((id) => {
      const message = this.#db.prepare(`SELECT ${columns} FROM messages WHERE id = ? AND deleted = 0`).get(id) as Message | undefined;
      if (!message) return [];
      this.#db.prepare(`UPDATE messages SET deleted = 1, text = '', command = NULL WHERE id = ?`).run(id);
      this.#events.forget('message', id);
      return [message];
    }));
  }

  toDeliver(agent: string): Message[] { return this.#waiting(agent, 0).filter((message) => !this.#isDeleted(message.id)); }

  /** Handed to the agent's session, but the agent has not confirmed them. */
  unconfirmed(agent: string): Message[] { return this.#waiting(agent, 1); }

  markHandedOver(id: string): void {
    this.#db.prepare(`UPDATE messages SET handed_over = 1 WHERE id = ? AND state = 'waiting'`).run(id);
  }

  confirmRead(id: string): boolean {
    return transaction(this.#db, () => {
      const read = this.#db.prepare(`UPDATE messages SET state = 'read' WHERE id = ? AND state = 'waiting'`).run(id).changes === 1;
      if (read && !this.#isDeleted(id)) this.#events.publish('message', this.get(id));
      return read;
    });
  }

  returnToQueue(id: string): void {
    this.#db.prepare(`UPDATE messages SET handed_over = 0 WHERE id = ? AND state = 'waiting'`).run(id);
  }

  #isDeleted(id: string): boolean { return this.#db.prepare('SELECT 1 FROM messages WHERE id = ? AND deleted = 1').get(id) !== undefined; }

  #waiting(agent: string, handedOver: 0 | 1): Message[] {
    return this.#db.prepare(
      `SELECT ${columns} FROM messages WHERE recipient = ? AND state = 'waiting' AND handed_over = ? ORDER BY seq`,
    ).all(agent, handedOver) as Message[];
  }
}
