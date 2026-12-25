# How the code is divided

```
Browser ── requests, live events ──▶ http.ts ──▶ workspace.ts ──▶ stores in SQLite
                                                     │
                     ┌───────────────┬───────────────┼───────────────┐
                 runner.ts      delivery.ts      watcher.ts      tasks.ts
                     │               │               │
             claude-session.ts   checks.ts       github.ts (gh)
                     │               │
                     └── containers.ts, repositories.ts (docker, git) 
```

`bin/agents.js` is the command, and `main.ts` starts everything for the project it was run in. Each open project is a process of its own. `workspace.ts` joins the parts, and is everything the owner can see and do.

## Server

| File | Job |
|---|---|
| `home.ts` | Finds the project of a folder and where its things are kept, makes sure it is open only once, and brings it over from the older app that kept all projects together |
| `database.ts` | SQLite, migrations, and transactions. Events are announced only after a commit |
| `events.ts` | Numbered events for the screen. A screen that reconnects asks for what came after its last number |
| `messages.ts`, `mentions.ts` | Every message, whether it is waiting, read, or failed, and who an @ means |
| `agents.ts`, `runner.ts` | Agents and their states. The runner starts, feeds, pauses, and resumes sessions |
| `claude-session.ts`, `translate.ts` | One Claude Code session in a container, and what its output means |
| `claude-info.ts`, `commands.ts` | What Claude Code told us: models, commands, plan limits, and what fills each agent's memory. Which commands the owner can use |
| `secrets.ts`, `claude-login.ts` | The Keychain, and the Claude login from the owner's own folder. Only its short-lived part is read, and only Claude Code renews it |
| `tasks.ts` | From a request to a plan, prompts, and a working team |
| `tools.ts`, `instructions.ts` | What agents can do in the app, and what they are told |
| `blockers.ts`, `attention.ts`, `needs-you.ts` | Who is blocked, and what waits for the owner |
| `delivery.ts`, `checks.ts` | Runs the checks on one exact commit, then pushes that commit and opens the PR. Asks again before each step whether the work is still wanted |
| `watcher.ts`, `github.ts` | Follows open PRs. Nothing in `github.ts` can merge |
| `repositories.ts`, `git.ts` | The app's own copy of each project, and moving commits in and out of containers |
| `local-hub.ts` | Takes GitHub's place for a project that isn't there: keeps versions of the owner's folder, and writes a finished change into it |
| `change-map.ts` | The map, the reading order, and the risk marks, from the real diff |
| `http.ts` | The web server, its key, and its checks |

## Screen

`live.ts` holds one copy of what the screen shows, and only server events change it. `route.tsx` makes the address decide what is shown. Each view has its own file. Logic without a screen is in `conversation.ts`, `session-lines.ts`, `own-commands.ts`, `usage.ts`, `patch.ts`, `map-layout.ts`, `wire.ts`, `characters.ts`, and `mood.ts`.

Each agent has a character. `characters.ts` decides which one from the agent's name and job, and `mood.ts` decides what it shows, only from real states and events: the agent's state, its blockers, whether a step is running, and what just happened (a message, a commit, a failed test, a PR). `Creature.tsx` shows it, and `styles.css` moves it. The pictures in `web/src/characters` are drawn in 3D by `node web/art/render.ts`, so the page needs no 3D library and no WebGL. To add a role, add it to `characters.ts` and to the drawing, and run that command again.

## Rules that must stay true

1. A message is saved before it is sent, and is "read" only when Claude Code confirms that exact message.
2. Git on the Mac runs only in the app's own copies, never inside a folder an agent can write to. An agent can change the Git settings and hooks in its container, and those must never run on the Mac. For a project without GitHub, `local-hub.ts` reads and writes the files in the owner's folder, but never changes that folder's own Git.
3. The commit that is pushed is the commit that was checked.
4. An agent's identity comes from its session, never from what it says. This stops mistakes and simple tricks. It is no wall between agents of one project, because they share a container and can use `sudo` in it.
5. No code can merge, force-push, or push to a branch the app didn't create.
6. What the owner approves is what they saw. A plan is approved with its version, and new commits are announced on the PR page but don't replace what is being read.
7. Only the owner's messages can run a Claude Code command. Text from agents always reaches others as a message.
8. The owner's folder changes only when the owner puts one exact commit into it. It is written completely or not at all, and never over something the owner changed.
9. A deleted message keeps only its ID, so that it can't arrive a second time. Its text is gone from the messages and from the events.
10. A deleted task leaves the database at once. Its code is deleted after that, and what is left to delete is remembered in `deleted_code` until it is done.
11. One project is commanded by one process. The lock in `home.ts` is taken before anything of the project is read.

## After a crash

`Workspace.recover()` runs at each start, once Docker answers:

1. Containers start, and Claude Code processes left from before are ended. Each process carries a mark with its agent, so nothing else is touched.
2. For each message that was handed over but not confirmed, the session file is searched for its ID. Only messages that aren't there are sent again.
3. Projects that were still being prepared are prepared again, and deliveries that were cut off continue.
4. If a project's volume is gone, the code is put back from the app's own copy (`#withCode`).

`server/test/docker/whole-app.test.ts` kills the real app in the middle of a step and checks all of this. `local-app.test.ts` next to it does the whole way for a folder that was never committed, and deletes the task at the end.

## Tests

| Where | What is real |
|---|---|
| `server/test` | The logic and SQLite. Docker, GitHub, and Claude are stand-ins |
| `web/test/browser` | A real browser and the real server, with scripted agents |
| `server/test/docker` | Containers, Git, and Claude Code itself. Only Claude's answers, GitHub, and the Keychain are stand-ins |
| `pnpm proof` | Everything, with real answers from Claude. Needs a Claude login |
