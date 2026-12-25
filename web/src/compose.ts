import { draftOf, setDraft } from './drafts.ts';
import { go } from './route.tsx';

export const messageDraft = (chat: string) => `message ${chat}`;
let wanted: string | undefined;

/** Opens a chat's message field with some text to start from, such as "@qa ". What was already typed is kept. */
export function compose(chat: string, start: string): void {
  const typed = draftOf<string>(messageDraft(chat)) ?? '';
  if (!typed.trim()) setDraft(messageDraft(chat), start);
  else if (start.startsWith('@') && !typed.startsWith(start.trim())) setDraft(messageDraft(chat), start + typed);
  wanted = chat;
  if (window.location.pathname !== `/chats/${chat}`) go(`/chats/${chat}`);
  window.dispatchEvent(new Event('compose'));
}

/** Whether the owner just asked for this chat's message field. True only once. */
export function takeFocus(chat: string): boolean {
  if (wanted !== chat) return false;
  wanted = undefined;
  return true;
}
