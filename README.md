<p align="center"><img src="docs/images/main.png" width="128" height="128" alt="Main, the agent that leads the team"></p>

<h1 align="center">Deckhands</h1>

<p align="center"><strong>Run a team of real Claude Code agents on your own project, from one screen. Only you can merge.</strong></p>

You talk to one main agent. Together you agree on a plan and a team. The agents build it in a container while you watch their chat and step in when you want. You get a pull request (PR) with a map that makes it quick to review.

[![Demo: you ask for a feature, approve the plan and team, watch the agents build it, and review the PR](docs/video/deckhands-demo.gif)](docs/video/deckhands-demo.mp4)

<p align="center"><a href="docs/video/deckhands-demo.mp4">Watch the video in full quality</a> (49 seconds, recorded in the real app with scripted agents)</p>

## Why Deckhands

- **See everything.** Every message between agents is in one chat. Write to any of them with `@name`.
- **Know who is stuck.** The team map shows who waits for whom, and "Needs you" collects what waits for you.
- **You decide the plan.** You approve the plan, the team, and every prompt before any agent starts, and you set the maximum number of agents.
- **Review faster.** The PR page shows how the changed files connect, which to read first, and which are risky. Choose a line to ask about it.
- **Nothing gets lost.** After a crash or a restart, the chat is complete and the agents continue where they were.
- **GitHub is optional.** Any folder works. Without GitHub, you put the finished work into your folder with one button.

## What you need

- A Mac. Linux and Windows are not supported yet.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/), running, with at least 8 GB of memory (Settings, Resources).
- Node 24 or newer, pnpm, and Git.
- A Claude plan that includes Claude Code. Agents use up its limits like you do.
- For projects on GitHub: its command line tool, signed in with `gh auth login`.

## Set up

### 1. Install

In the folder with this code:

```sh
pnpm install
ln -s "$PWD/bin/agents.js" /opt/homebrew/bin/agents
```

The second line gives you the `agents` command everywhere. Any other folder in your `PATH` works too.

### 2. Log in to Claude

**With a token of its own.** It lasts a year and can do less than your normal login, so it is the safer choice:

```sh
claude setup-token
security add-generic-password -U -s agents-platform-claude -a claude -w
```

The first command prints a token. The second one asks for it and keeps it in your Keychain. Never paste the token into a chat.

**Or with the login you already have.** Name the folder that Claude Code uses (its `CLAUDE_CONFIG_DIR`) in `~/Library/Application Support/Agents Platform/settings.json`:

```json
{ "claudeFolder": "~/.claude-work" }
```

The app reads only the short-lived part of that login. When it runs out, Claude Code on your Mac renews it, with one tiny question.

### 3. Start

```sh
cd ~/code/shop
agents
```

Your project opens in the browser. The first start builds the agents' Docker image, which takes a few minutes. Agents work only while the command runs and your Mac is awake. Press Ctrl+C to close the project.

For a second project, run `agents` there in another terminal. Each project has its own page and chats.

## How it works

1. **Check the commands.** The first time, look at the suggested checks, because they decide what must pass before a PR opens.
2. **Start a task.** Say what you want. Main may ask something, then shows a plan and a team.
3. **Approve.** Change the team, choose who must agree before the PR, and set the maximum number of agents.
4. **Check the prompts** and start the agents.
5. **Watch and step in.** Type `@qa` to write to that agent, or nothing to write to main. A soft sound tells you when an agent writes to you. You can turn it off in the inbox.
6. **Review the PR.** Then merge it on GitHub, or put it in your folder.

![The PR page, with the map of the change and the files to read first](docs/images/pull-request.png)

You also control Claude Code for each agent: model, effort, memory, and commands such as `/compact`. The [guide](docs/guide.md#claude-codes-controls) explains how.

## Meet the crew

![The Deckhands characters](docs/images/family.png)

The one at the top of this page is main, who leads the team. Every agent has its own character, chosen by its name and job, and no two in a team look the same. It shows what the agent is really doing: it thinks, works, talks, rests, is glad about a commit, or raises a hand when it needs you. Characters keep still if your Mac is set to reduce motion.

## Is it safe?

- Agents have full permissions, but only inside their Docker container. They don't have your files, your GitHub login, or control of Docker.
- The app pushes only to its own `agents/...` branches. It never force-pushes, and it has no code that can merge.
- The page is only reachable from your Mac, with a key.
- **Agents can use the internet, and can read the Claude login they run with and the values you give the project. Use test keys, never production ones.**
- Agents of one project share a container, so "qa agreed" helps you but doesn't replace your own look at the PR.

More in the guide: [how it stays safe](docs/guide.md#how-it-stays-safe) and [known limits](docs/guide.md#known-limits).

## Good to know

Deckhands is new. Its tests cover real containers and a real browser, and real agents have built a small task with it. In all of them GitHub was a stand-in, so **opening a PR on the real GitHub is not tested yet.**

- [Settings](docs/guide.md#settings) and [where things are kept](docs/guide.md#where-things-are)
- [Projects without GitHub](docs/guide.md#projects-without-github)
- [Deleting messages and tasks](docs/guide.md#deleting)
- [If something goes wrong](docs/guide.md#if-something-goes-wrong)

## For development

```sh
pnpm test          # server and screen logic, a few seconds
pnpm test:browser  # the whole flow in a real browser, with scripted agents
pnpm test:docker   # real containers, needs Docker
pnpm typecheck
pnpm proof         # real Claude agents in real containers, needs a Claude login
```

Start with [how the code is divided](docs/architecture.md). The [design](docs/superpowers/specs/2026-12-25-agent-team-workspace-design.md) explains why it works the way it does. `node web/art/render.ts` draws the characters again.

Deckhands runs Claude Code. It is not made or approved by Anthropic.
