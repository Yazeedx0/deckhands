import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Agent } from '../../server/src/agents.ts';
import { commandIn, type Command } from '../../server/src/commands.ts';
import { MAIN_AGENT, recipientsOf } from '../../server/src/mentions.ts';
import { get, post } from './api.ts';
import { Button, Problem, useAction } from './bits.tsx';
import { ClearMemory } from './Claude.tsx';
import { messageDraft, takeFocus } from './compose.ts';
import { AgentCreature } from './Creature.tsx';
import { useDraft } from './drafts.ts';
import { useAppState } from './live.ts';
import { choiceFrom, completions, OWN, type Completion } from './own-commands.ts';
import { go, withQuery } from './route.tsx';
import { choiceName } from './usage.ts';

const NONE: Command[] = [];

/** to: the agent that gets what doesn't name anyone. Otherwise that is main. */
export function Composer({ chat, team, to: usual = MAIN_AGENT }: { chat: string; team: Agent[]; to?: string }) {
  const place = usual === MAIN_AGENT ? chat : `${chat} to ${usual}`;
  const field = useRef<HTMLTextAreaElement>(null);
  const [text = '', setText] = useDraft<string>(messageDraft(place));
  const [choice, setChoice] = useState(0);
  /** The text before the cursor, while it is being typed. */
  const [before, setBefore] = useState<string>();
  const [done, setDone] = useState<string>();
  const [clearing, setClearing] = useState<Agent[]>();
  // Sending again after a problem uses the same ID, so a message can't arrive twice.
  const attempt = useRef<{ id: string; text: string }>(undefined);
  const { busy, problem, run, clear } = useAction();
  const { needsYou, models } = useAppState();
  const write = (value: string) => { setText(value || undefined); clear(); setDone(undefined); };

  useEffect(() => {
    const open = () => {
      if (!takeFocus(place)) return;
      field.current!.focus();
      const end = field.current!.value.length;
      field.current!.setSelectionRange(end, end);
    };
    // After the text and the layout around it have changed.
    const soon = () => requestAnimationFrame(open);
    soon();
    window.addEventListener('compose', soon);
    return () => window.removeEventListener('compose', soon);
  }, [place]);

  const commands = useCommands(chat, /^\s*(@[\w-]+\s+)*\//.test(text));
  const everyone = team.map((a) => a.name);
  const isForUsual = usual !== MAIN_AGENT && !/@/.test(commandIn(text, commands.map((c) => c.name))?.for ?? text.replace(/`[^`]*`/g, ''));
  /** What is really sent: always with the name of the agent it is for, unless that is main. */
  const message = isForUsual ? `@${usual} ${text}` : text;
  const command = commandIn(message, [...OWN, ...commands].map((c) => c.name));
  const { to, unknown } = recipientsOf(command ? command.for : message, everyone);
  // Agents that were paused for going in circles continue when the owner writes to them.
  const circling = needsYou.find((n) => n.task === chat && n.kind === 'going-in-circles')?.details?.agents as string[] | undefined;
  const receivers = team.filter((a) => to.includes(a.name));
  const paused = receivers.filter((a) => a.state === 'paused' && !circling?.includes(a.id)).map((a) => a.name);
  const isBusy = receivers.some((a) => a.state === 'working');
  const options = before === undefined ? [] : [...mentions(before, team), ...completions(before, commands, models)];
  const isTyped = options.some((o) => before!.slice(o.start) === o.insert);

  const look = () => { const { value, selectionStart } = field.current!; setBefore(value.slice(0, selectionStart)); setChoice(0); };
  const choose = ({ start, insert }: Completion) => {
    const ahead = `${text.slice(0, start)}${insert} `;
    write(ahead + text.slice(before!.length).replace(/^ /, ''));
    // A command may have more to choose, such as the model.
    setBefore(ahead);
    setChoice(0);
    requestAnimationFrame(() => { field.current?.focus(); field.current?.setSelectionRange(ahead.length, ahead.length); });
  };
  const runOwn = async (name: string, own: string) => {
    if (name === 'clear') { write(''); return setClearing(receivers); }
    if (!/\s\S/.test(own)) { write(''); return go(withQuery({ agent: receivers[0]!.name })); }
    let said = '';
    const ok = await run(async () => {
      for (const agent of receivers) {
        const chosen = choiceFrom(own, agent, models);
        await post('agents/use', { agents: [agent.id], ...(name === 'model' ? { model: chosen.model } : { effort: chosen.effort }) });
        said = choiceName(chosen, models);
      }
    });
    if (ok) { write(''); setDone(`${to.join(' and ')} now ${to.length > 1 ? 'use' : 'uses'} ${said}`); }
  };
  const send = async (now: boolean) => {
    if (!text.trim() || busy) return;
    setBefore(undefined);
    if (command && receivers.length > 0 && OWN.some((c) => c.name === command.name)) return runOwn(command.name, command.text);
    if (attempt.current?.text !== message) attempt.current = { id: crypto.randomUUID(), text: message };
    const { id } = attempt.current!;
    if (await run(() => post(`chats/${encodeURIComponent(chat)}/messages`, { id, text: message, now }))) { write(''); attempt.current = undefined; }
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (options.length > 0) {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
      if (step) { event.preventDefault(); return setChoice((choice + step + options.length) % options.length); }
      if (event.key === 'Tab' || (event.key === 'Enter' && !(isTyped && choice === 0))) { event.preventDefault(); return choose(options[choice]!); }
      if (event.key === 'Escape') { event.preventDefault(); return setBefore(undefined); }
    }
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void send(false); }
  };
  const chosen = useRef<HTMLLIElement>(null);
  // In braces, because newer browsers return something here.
  useEffect(() => { void chosen.current?.scrollIntoView({ block: 'nearest' }); }, [choice, options.length]);

  return (
    <div className="relative border-t border-line bg-ground px-4 pt-3 pb-4 md:px-6">
      {options.length > 0 && (
        <ul role="listbox" id="completions" aria-label="Agents and commands" className="absolute right-4 bottom-full left-4 z-10 mb-1 max-h-72 w-fit min-w-52 max-w-[calc(100%-2rem)] overflow-y-auto rounded-control border border-line-strong bg-surface py-1 md:left-6">
          {options.map((o, i) => (
            <li key={o.label} id={`completion-${i}`} ref={i === choice ? chosen : null} role="option" aria-selected={i === choice} onMouseDown={(e) => { e.preventDefault(); choose(o); }}
              className="flex cursor-pointer gap-3 px-3 py-1.5 text-small aria-selected:bg-raised">{o.agent && <AgentCreature id={o.agent} size={20} className="-mr-1" />}<span className="shrink-0">{o.label}</span> <span className="truncate text-soft">{o.detail}</span></li>
          ))}
        </ul>
      )}
      <Problem className="mb-2">{problem}</Problem>
      <div className="rounded-window border border-line-strong bg-surface focus-within:border-fg">
        <textarea
          ref={field} rows={2} value={text} aria-label="Message" placeholder={`Write to ${usual}, or type @ for an agent and / for a command`}
          role="combobox" aria-expanded={options.length > 0} aria-controls="completions" aria-autocomplete="list" {...(options.length > 0 && { 'aria-activedescendant': `completion-${choice}` })}
          onChange={(e) => { write(e.target.value); look(); }} onKeyDown={onKeyDown} onBlur={() => setBefore(undefined)}
          className="block max-h-72 min-h-16 w-full resize-none bg-transparent px-4 pt-3 outline-none placeholder:text-link"
        />
        <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
          <p role="status" className="mr-auto pl-1 text-small text-soft">
            {done ?? (unknown.length > 0
              ? <><span className="text-fault">There is no {unknown.join(' or ')} in this chat.</span> If you don’t mean an agent, put it in `backticks`.</>
              : <>{command ? `Runs /${command.name} in` : 'To'} {to.join(', ')}{paused.length > 0 && `. ${paused.join(' and ')} will read it after you resume ${paused.length > 1 ? 'them' : 'it'}`}</>)}
          </p>
          {isBusy && text.trim() && !command && <Button disabled={busy || unknown.length > 0} onClick={() => void send(true)} title="Interrupts what the agent is doing">Send and interrupt</Button>}
          <Button look="primary" disabled={busy || !text.trim() || unknown.length > 0} onClick={() => void send(false)}>Send</Button>
        </div>
      </div>
      {clearing && <ClearMemory agents={clearing} onClose={() => setClearing(undefined)} />}
    </div>
  );
}

function mentions(before: string, team: Agent[]): Completion[] {
  const typed = /(?:^|[^\w.@-])@([\w-]*)$/.exec(before)?.[1];
  if (typed === undefined) return [];
  return team.filter((a) => a.state !== 'stopped' && a.name.startsWith(typed.toLowerCase()))
    .map((a) => ({ start: before.length - typed.length, insert: a.name, label: `@${a.name}`, detail: a.job, agent: a.id }));
}

/** What Claude Code offers in this chat, asked for when the owner first types a command. */
function useCommands(chat: string, isWanted: boolean): Command[] {
  const [commands, setCommands] = useState(NONE);
  useEffect(() => { if (isWanted) get<Command[]>(`chats/${encodeURIComponent(chat)}/commands`).then(setCommands, () => {}); }, [chat, isWanted]);
  return commands;
}
