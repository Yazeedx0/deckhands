# Agent team workspace: design

Date: 2026-12-25. Status: approved and built. The run with real agents (section 10)
is still to do.

This replaces the original brief. Where they differ, this document wins.
Items marked **(my call)** were filled in by Claude and can be changed.

## 1. What this is and why

A local web app, for one person, to run a team of real Claude Code agents on
their own projects. The owner talks to one main agent. Together they agree on a
plan and on how many agents are needed. The agents build it while the owner
watches the chat and steps in. The result is a pull request (PR) that is quick
to understand. The owner merges it on GitHub.

The point is **control without babysitting terminals**: see every message, talk
to any agent, and review finished work fast.

### Goals

1. Chat is the main screen. Every message between agents, and with the owner, is
   shown live and saved.
2. The owner can `@mention` any agent and get a reply from that agent.
3. The main agent suggests the team. The owner chooses how many agents and what
   each one does.
4. The main agent writes each agent's prompt from the approved plan. The owner
   can read and edit it before the agent starts.
5. Agents have full permissions inside Docker, with no approval pop-ups.
6. Agents can add commits to a PR. Only the owner merges, on GitHub.
   Without GitHub, only the owner puts the work into their folder.
7. PRs are as easy and fast to review as possible, with a graph of the change.
8. A solid backend: no lost messages, and everything survives a restart.
9. The owner can delete tasks and messages.
10. A project that is not on GitHub opens like any other.

### Not in the first version

- A merge button, or any way for the app to merge.
- Channels, message search, reusable agent templates.
- Building Mac or iPhone apps (agents run on Linux).
- Agents starting Docker containers of their own.
- Screenshots of UI changes on the PR page (the best next addition).
- Building several tasks at once in the same project. A finished PR can wait for
  review while the next task is built.
- Other users, remote access, or Git hosts other than GitHub.

### This fails if

- A message is shown that was never really sent, or a sent one disappears without
  the owner deleting it.
- An agent merges something, or pushes to the default branch.
- The owner has to read a whole diff to know what a PR does.
- More agents are running than the owner agreed to.

## 2. How it works for the owner

### Start a project

The owner runs `agents` in a project's folder, like `claude`, and the browser opens
with that project only. The app takes a fresh copy from GitHub and never touches the
owner's folder. Unpushed work is not included, and the app says so if it sees any.

A project without a GitHub remote opens too, also without any commit. Agents then get
the files as they are in the folder, without secrets and installed packages, and each
new task starts from the newest ones. The PR exists only in the app. "Put it in my
folder" writes the exact commit the owner looked at, uncommitted, all of it or nothing,
and never over the owner's own changes **(my call)**. Once the project is on GitHub, new
tasks go there.

The app suggests two lists from the project's files: setup commands and check
commands (lint, types, tests). The owner confirms or edits them. The owner
can also enter environment values the project needs.

Changed on 2026-12-25. The first version was one app with all projects in it, started
from its own folder. The owner: "I need to open it within the project I'm working on"
and "I don't need all projects together". So each project is an app of its own, with its
own process, address, and database. Closing one never touches another. One shared app
that shows one project at a time was considered, but then closing one terminal would
stop everybody's agents. The Claude login, settings, and page key are still shared.

### Agree on the plan and team

The owner describes what they want. The main agent may ask questions, then posts
one card:

```
PLAN: Export to CSV
  What    Add an export button and a CSV download
  Why     Uses the existing report query, so no new data code
  Risks   Large exports could be slow
  Done    Button works, empty list works, tests pass
  Size    about 250 lines, 1 PR

TEAM (3)
  Backend    builds the export          [Edit] [Remove]
  Frontend   adds the button            [Edit] [Remove]
  QA         tests both  [x] must agree  [Edit] [Remove]
  [+ Add agent]        Maximum agents [3]
                      [Ask for changes]  [Approve plan and team]
```

- Roles are free text, not a fixed list.
- **Maximum agents** is set by the owner and starts at the size of the team. The
  main agent can create and start more agents by itself up to that number. Beyond
  it, the main agent posts a card and waits.
- Each agent has a **must agree before the PR** tick box, shown on the card. The
  main agent suggests who gets it, and the owner decides. The app follows the box,
  never the agent's name. This document calls such an agent a reviewer **(my
  call)**.
- If the owner removes every agent, the main agent does the work itself.
- If main sends a new plan while the owner is changing the old one, the app says so
  and keeps the owner's changes. A plan the owner hasn't seen can't be approved.
- If the plan would change more than about 400 lines, the main agent suggests
  splitting it into smaller tasks done one after another **(my call: small PRs
  are the biggest help to fast review)**. The split is saved as a list of upcoming
  tasks, and each one gets its own plan and team card.
- The next task can start once the previous PR is open. It starts from the default
  branch. If it needs the unmerged work, the main agent says so and it waits
  **(my call)**.

### Check the prompts

After approval, the main agent writes one prompt per agent:

```
Backend's prompt                                   [Edit] [Start]
  Your job:     build the export, steps 1-2 of the plan
  Your files:   export and its tests
  Work with:    QA, message them when it's ready to test
  Done when:    tests pass and QA agrees
                                                   [Start all]
```

Every prompt has those four parts, plus the approved plan and any contract shared
between agents, such as the shape of an API. The app saves the exact prompt used.

### Watch and step in

```
AGENTS         EXPORT TO CSV                      [Chat] [Activity] [PR]
● Main         Backend → QA: Ready for you to test
● Backend      QA → Backend: Export crashes on an empty list
● Frontend     You: @QA how did you find that?
○ QA                                               read by QA
               QA → You: I exported a project with no rows
+ Add agent
               [ Message...   type @ to choose an agent ]
```

- Each task has its own chat. Each project also has a main chat for talking to
  the main agent when no task is open.
- `@QA` goes to QA, and QA answers in the same chat. Several mentions go to each
  agent named. With no mention, the message goes to the main agent.
- A message shows as **waiting**, **read**, or **failed**. A busy agent reads it
  after its current step. **Send now** interrupts the agent instead.
- Commands, file edits, and test runs are in Activity, not in Chat.
- Clicking an agent shows its state, model, memory, prompt, branch, activity, and use.
- **Pause** stops the agent right away and holds its messages. **Resume**
  continues where it was, with its memory intact. **Stop** ends it for this task.
- The owner can add an agent at any time by describing its job. The main agent
  writes the prompt, and the maximum goes up by one.

Agent states: not started, working, idle, blocked, paused, waiting for you,
stopped, failed.

### Claude Code's controls

Added on 2026-12-25, after the owner used the app: "I want to add all Claude Code in
terminal in our app, like can I see usage, models, effort, all of these."

- **Model and effort** belong to each agent. The owner sets them with the plan, in the
  agent's panel, or for everyone at once. A running agent switches with its next step.
  New agents get what main has. Main can't choose models, because they cost the owner.
- **Usage** shows the plan's limits as Claude last reported them, and the tokens of
  each agent. Prices are what the API would cost, and are named as such.
- **Memory** shows how full an agent's context is and with what. The owner can compact
  it, or clear it. A cleared agent gets its prompt again and goes on.
- **Commands** start with `/`, after the names of the agents they are for. The owner's
  text goes to Claude Code as it is, and its answer comes back as a message. Only the
  owner's messages can be commands, never those of agents.
- **Session** shows one agent's own words, steps, and messages in order.

Three ways were considered. A real terminal in the page would start a second Claude Code
on the same session, and the app would lose track of what was read. Copying the terminal's
text would break with each update. So the app uses what Claude Code offers to programs,
and shows it in its own screens.

Left out: commands that need a real terminal, cost extra, or start agents or schedules
the app can't show or stop.

### Inbox

Asked for by the owner on 2026-12-25. The owner and every agent have an inbox that
updates live, without refreshing.

- **The owner's inbox** holds every message sent to them, across the project's chats and
  tasks, newest first, with an unread count. Opening one goes to it in the chat.
- **Each agent's inbox** shows what was sent to it and whether each message is
  waiting, read, or failed, so the owner can see what a busy agent hasn't read.

### See who is blocking whom

Asked for by the owner on 2026-12-25. When an agent can't continue because of
another agent, the owner sees it at once:

```
BLOCKED (1)
  Frontend  is waiting for  Backend      12 min
  Needs the address of the export        [Open chat] [Message Backend]
```

- It shows in the sidebar, on both agents, and as a marked message in the chat.
- The blocking agent gets the reason as a message, and the main agent is told.
- It clears when the blocked agent says it can continue.
- Agents waiting on each other in a loop go to Needs you immediately. Any other
  blocker goes there after 10 minutes **(my call, adjustable)**.

### When agents stop for the owner

Agents never ask before running a command. Work waits for the owner only when:

1. The plan and team need approval, or the main agent wants more agents than the
   maximum.
2. Prompts are ready to start.
3. A PR is ready to review.
4. Two agents have exchanged 10 messages in a row with no new commit and no
   message from the owner. Those two are paused **(my call, adjustable)**.
5. A commit changes GitHub's automation files (see section 5).
6. An agent has failed, or the Claude usage limit is reached.
7. The checks failed, or a reviewer disagreed, three times in a row for the same
   work.
8. Agents are blocking each other in a loop, or one has been blocked for 10
   minutes.

A small "Needs you" list at the top of the sidebar shows these.

### Review the PR

When the work is done, the app runs the check commands itself, in a clean working
copy. If they pass and every reviewer agrees, the app pushes the branch and opens
the PR. If not, the reason goes to the main agent to fix.

- After three failed tries it stops and asks the owner, who can send guidance or
  choose **Open PR anyway**. That PR is clearly marked "opened with failures"
  **(my call)**.
- A check that fails is also run without the change. If it fails there too, it
  doesn't block the PR **(my call)**. It could still hide a new problem, so the
  main agent is asked to compare both outputs, and the PR page shows both.
- If a reviewer is stopped or fails, the owner is asked to replace it or untick
  the box.

The PR page is built to answer "what is this, is it safe, where do I look?":

```
PR #14  Export to CSV                               [Open on GitHub]
Adds a CSV download to reports. Reuses the report query.
6 files  +212 -18  |  Checks passed  |  QA agreed  |  GitHub checks running

MAP                                      READ THESE FIRST
 [Report page]──▶[Export button NEW]      1. export.ts     new core logic
                        │                 2. routes.ts     new public address
                        ▼                 THEN
 [Report query]◀──[Export NEW ⚠]          3. ExportButton.tsx
                        │                 SKIM
                        ▼                 4. tests (2), lock file
                  [Routes changed]

[All changes]  [New since you last looked: 2 commits]
```

1. **Summary.** At most three lines, written by the main agent.
2. **Facts.** Size, the app's own check results, QA, and GitHub's checks.
3. **Map.** A graph of changed files and what they connect to. Box size shows how
   much changed, color shows new, changed, or deleted, and ⚠ shows risk. Clicking
   a box opens its diff. The app builds it from the real diff and the code's
   imports, not from an agent's description. Imports are read for TypeScript,
   JavaScript, and Python; files in other languages are grouped by folder without
   lines **(my call)**.
4. **Read these first.** An order with a one-line reason each. The main agent
   proposes it. Tests, generated files, and lock files are folded under "Skim".
   Every changed file is always listed, even if the main agent forgets one.
5. **Risk marks.** Fixed rules, not opinion: login and permissions, payments,
   database changes, deletions, new dependencies, configuration.
6. **New since you last looked.** Only what changed since the owner pressed **Mark
   as looked at**. Commits that arrive while the owner is reading are announced,
   and don't replace what is on the screen.
7. **Ask or request a fix.** Selecting a line opens a message to the agent that
   wrote it. The message and reply go in the task chat with a link to the line.

The PR description on GitHub carries the same summary, the reading order, and a
simple version of the map, which GitHub can draw.

### After the PR is open

- Agents fix what the owner asks for and add commits. The app runs the checks,
  then pushes to the same PR without asking the owner. The three-tries rule also
  applies here, and to failed GitHub checks.
- Every check result and review belongs to one exact commit. Reviewers don't have
  to repeat their review for each fix, but the page then says "QA agreed on an
  earlier version", with a button to ask for a new review **(my call)**.
- The team stays available until the PR is merged or closed. Idle agents are
  closed to free memory and reopened, with their memory, when a message arrives.
- The app checks GitHub about once a minute while a PR is open. Review comments
  from the owner's own GitHub account go to the main agent, which passes them on.
  Comments from anyone else are shown, and reach agents only if the owner
  forwards them **(my call: on a public repo, anyone could write instructions)**.
- Failed GitHub checks go to the main agent.
- If the owner pushes to the PR branch, the app brings those commits in before
  agents continue.
- If other work on the default branch conflicts with the PR, the PR page says so and
  the main agent is asked to solve it.
- When the PR is merged, the task is marked done and its agents stop. When it is
  closed without merging, the task is marked cancelled. History is kept until the
  owner deletes it.

### Deleting

- One message, all messages of a chat, or a whole task, each after a question that says
  what stays. There is no undo **(my call)**.
- An agent keeps what it has read in its memory, and the app says so. A message that
  was not read yet never arrives. Clearing a chat leaves those in place, so that work
  doesn't stop without a sign **(my call)**.
- A deleted task takes its agents, their files, and its branches in the app with it. The
  app never deletes anything on GitHub: an open PR stays open.

### Closing and reopening the app

Agents work only while the app is running and the Mac is awake. After a restart,
all history is there and agents show as paused, with **Resume all**. Nothing
restarts by itself **(my call)**.

If Claude's usage limit is reached, agents pause and the app shows when it
resets. The owner resumes them with one click.

## 3. Ways to build it

**A. Agents directly on the Mac.** Simplest, and agents can use every installed
tool. But with full permissions they could change any file, and could reach the
owner's GitHub login, so the merge rule would not be a hard lock.

**B. Agents in Docker, driven by our own backend. Picked by the owner.** Agents
see only the project copy, never the GitHub login. Costs: more setup, project
tools installed in the container, no Mac or iPhone builds.

**C. Claude Code's built-in agent teams.** Ruled out: they can't run from an app,
and teammates stop when the session restarts.

**D. A new Claude run for each message (the original brief).** Ruled out: a
mention would wait for the agent's whole turn, which works against control.

## 4. Technical design

The owner left these choices to Claude, except Docker.

- **TypeScript** for backend and screen, on Node. React and Vite for the screen.
- **Claude Agent SDK for TypeScript**, which runs the real Claude Code. The image
  installs the Claude Code version that matches the SDK. Both are pinned.
- **SQLite**, one file for each project in an app data folder outside of it, with
  migrations.
- **Server-sent events** for live updates, and ordinary requests for actions.
  Events are numbered, and browsers reconnect by themselves from the last number
  they saw, so a reconnecting screen gets exactly what it missed.

### Parts

| Part | Job |
|---|---|
| Web screen | Chat, activity, agents, cards, PR page |
| API and live updates | Commands from the screen, numbered events to it |
| Task engine | Plan, team, prompts, task and agent states, waiting rules |
| Message service | Saves, delivers, and confirms messages |
| Agent runner | Starts, feeds, interrupts, stops, and resumes Claude sessions |
| Container manager | One container per project, its image, volume, and setup |
| Git and GitHub service | Host-side copy, pushes, PRs, comments, check status |
| PR analyzer | Map, reading order, risk marks, "since you last looked" |

Each has a small interface and can be tested alone. Only the Git and GitHub
service can touch GitHub.

### Agents and containers

- One container per project, shared by its main agent and team. A Docker volume
  holds the code, installed tools, and Claude's session files.
- Each agent is one long-lived Claude session, run inside the container through
  the SDK's custom process option, with streaming input.
- The main agent belongs to the project and keeps its memory across tasks. Other
  agents belong to one task.
- Sessions use full permission mode and a non-root user, because Claude Code
  refuses that mode for root. The user has passwordless `sudo` in the container.
- Each agent has its own working copy and branch: `work/<task>/<agent>`. The main
  agent combines them into `agents/<task>`, which becomes the PR. Reviewers test
  that combined branch.
- Each agent, and the app's own check run, gets its own range of ports, passed in
  as environment values, so two running copies don't collide.
- Projects whose tests need a database or similar service install it inside the
  container through the setup commands. Each agent, and the app's check run, gets
  its own database name the same way as its ports **(my call: the first project
  isn't known yet)**.
- The project's own Claude settings load. The owner's personal ones do not.
- Claude Code's built-in ways to start or message other agents are turned off, so
  the agents running are exactly the ones the owner approved.
- Session clean-up is set far beyond the 30-day default, or old agents could not
  be resumed.
- At most 5 agents work at once in a project, adjustable. Docker on this
  Mac has about 8 GB, and Claude's guidance is about 1 GB per agent.
- Stopping an agent must confirm that its process **inside** the container is
  gone. Ending the outer `docker exec` is not enough. After a crash, processes left
  from before are ended first.
- **Limit of this choice:** agents of one project are not protected from each other.
  With `sudo` in a shared container, a misled agent could fake a teammate's message,
  review, or check result. It still can't merge, reach GitHub, or press the owner's
  buttons. One container per agent would close this, but needs much more memory.

### Tools the app gives agents

- Everyone: `send_message` (to an agent or the owner), `report_blocked` (by whom
  and why), `resolve_blocked`, `task_info`.
- Main agent also: `propose_plan_and_team`, `write_agent_prompt`,
  `request_agent`, `submit_for_pr`, `push_pr_commits`, `describe_pr`.
- Teammates also: `record_review` (agreed, or problems found, for one commit).

The backend attaches each tool to one agent's session, so an agent cannot send as
someone else through its tools. See the limit above for what a shared container means.
Every teammate has `record_review`, because the owner can make any agent a reviewer later,
but only reviewers' answers count.

### Messages

1. A message is saved before anything else happens, with sender, receiver, task,
   time, and a unique ID.
2. It is handed to the receiver's session: after the current step normally, or
   immediately for "Send now".
3. It becomes **read** only when Claude Code confirms it took that message in.
4. After a crash, unconfirmed messages are checked against the agent's session
   file by ID. Only those not found are sent again.

Chat shows only `send_message` calls and the owner's messages. One exception: if
the owner messages an agent and its turn ends without a reply, the agent's final
text is posted as the reply. It is still the agent's own text.

### Git and GitHub

- Agents commit only inside the container. They have no GitHub login.
- The app keeps its own clean copy of the repo on the Mac. Commits leave the
  container as a Git bundle and enter that copy. The app **never runs Git on the
  Mac inside a folder an agent can write to**, because repo settings and hooks can
  run commands.
- The app pushes only `agents/...` branches it created. It never force-pushes,
  never pushes the default branch, and contains no merge code.
- Pushes and PRs use the owner's existing `gh` login, so PRs appear under the
  owner's name. If a repo requires someone else's approval to merge, the app says
  so when the project is added.

### Saved data

Projects, tasks, plans, agents, prompts (every version), messages with delivery
state, activity events, what Claude Code offers and last reported, check runs, QA reviews, PRs, the last commit the owner
looked at, and GitHub comments already handled. Task, agent, and message states
change only through defined steps, inside a transaction.

## 5. Safety

- **The app's own door.** It listens only on this Mac, and every request needs a
  secret created at start-up. This matters because containers can reach services
  on the Mac, and an agent must not be able to press "Approve". Requests from
  other websites are refused.
- **The container** gets no home folder, no Docker control, and no GitHub or SSH
  login. CPU and memory are limited.
- **GitHub automation files.** A commit that changes `.github/workflows` could run
  with GitHub's own permissions and merge something. The app holds such commits
  until the owner allows them. Existing workflows that give PR code write access
  remain a risk, so branch protection is recommended where available.
- **Secrets.** The Claude login and project values are kept in the Mac's Keychain
  and removed from logs and messages when they appear word for word.
- **Known risk.** Agents have open internet access, needed for Claude and for
  packages. An agent misled by harmful text could leak the project's code, its
  environment values, or the Claude login. Use test values, not production ones.

## 6. Claude login

The Mac's Claude login can't be seen from Docker. On 2026-12-25 the owner chose to
use the login they already have in one Claude Code folder, named in the settings.
The app reads only its short-lived access part from the Keychain when an agent
starts. The part that can renew it never enters a container. When it is about to
end, Claude Code on the Mac renews it. An agent whose login runs out while it works
is started again once, with the renewed one. This login can do more than a token from
`claude setup-token`, which still works as the other choice and lasts a year.

All agents share the owner's usage limits. This is for private use. Anthropic does
not allow apps offered to other people to use claude.ai logins without approval.

## 7. When things go wrong

| Problem | What happens |
|---|---|
| App crashes | On restart, agents left running are ended and show as paused, with history intact. Checks that were cut off run again |
| Agent's session ends unexpectedly | One automatic resume, then "failed" in Needs you |
| Docker isn't running | The app says so, tries again every 10 seconds, and continues by itself |
| Push is refused because the branch moved | Bring in the new commits, main agent combines, push again |
| GitHub is unreachable | Work continues, pushes wait and retry |
| Container or volume is deleted | Chat history remains, and the code is copied again with every commit the app had checked. Newer work and agent memory are lost, and the app says so |

## 8. Prove these first

Each could change the technical design, so they come before anything else:

1. Tools provided by the backend work when Claude Code runs inside a container.
   The docs don't say. If not, use a small tool server with a secret per agent.
2. A message sent mid-work is read after the current step and is confirmed by ID.
3. A session resumes with its memory after the container restarts.
4. The owner's Claude login works in the container through the SDK.

## 9. Order of building

1. The four proofs above.
2. One project, main agent, live saved chat, restart and resume.
3. Plan and team card, prompts, several agents, mentions, pause and stop.
4. Working copies, checks, QA, push, and PR.
5. PR page: summary, reading order, map, "since you last looked", ask on a line.
6. GitHub comments, failed checks, usage limits, and failure handling.

Each step ends with something the owner can use.

## 10. How we know it works

Automated tests cover message delivery, state changes, push rules, and the PR
analyzer, using a stand-in for Claude. Then one full run with real agents on a
small test repo:

1. Ask for a feature. Change the suggested number of agents, then approve.
2. Edit one prompt and start the team.
3. See agents message each other live. Mention one mid-work and get its reply.
4. QA reports a problem and the developer fixes it.
5. A PR opens after the checks pass, and its page shows the map and order.
6. Ask for a fix from a line on the PR page. A new commit appears, and "since you
   last looked" shows only that.
7. Kill the app mid-work, reopen, resume. No message is lost or doubled.
8. From inside the container, try to push, merge, and call the app's own API. All
   three fail.
9. Merge on GitHub. The task is marked done.

## 11. Look

The owner asked for the look of their Area0 landing page
(`~/Develop/Area0/landing-page`): its colors, type, and component feel, adapted
to a dense working app.

## 12. Left to the builder

Libraries for the graph and diff views, exact database tables, base image contents, and wording of the main
agent's own instructions.
