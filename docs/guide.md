# Deckhands guide

The details behind the [README](../README.md).

The app was called Agents Platform before. Its folder, Docker volumes, and Keychain entries still have that name, and the command is still `agents`.

- [Projects without GitHub](#projects-without-github)
- [Deleting](#deleting)
- [Claude Code's controls](#claude-codes-controls)
- [Settings](#settings)
- [Where things are](#where-things-are)
- [How it stays safe](#how-it-stays-safe)
- [Known limits](#known-limits)
- [If something goes wrong](#if-something-goes-wrong)

## Projects without GitHub

Any folder can be a project, also one without Git or without a commit. Only your home folder, and folders around it, are refused.

- Each new task starts from the files as they are in your folder, also those you have not committed.
- Agents don't get files that look like secrets (`.env`, `*.key`, `*.pem`, and similar), installed packages such as `node_modules`, or what your `.gitignore` leaves out. The project's settings name the secrets that stayed out, and you can give agents test values there. **Files that you added to Git yourself always go to agents, also if they hold a secret.**
- You review the PR in the app, as usual. **Put it in my folder** then writes exactly the version you looked at into your folder. Your own changes stay, and nothing is committed, so you can look at it first. If you and the agents changed the same place, nothing is written and the app names the files.
- When you put the project on GitHub later, new tasks go there by themselves.

## Deleting

- **A message:** point at it and choose the bin. An agent that has read it still remembers it. One that hasn't never gets it.
- **All messages of a chat:** the button with three dots at the top. Messages an agent still has to read stay, so the work goes on. To make an agent forget, use "Clear memory".
- **A task:** the same menu. Its agents stop, and its chat, plan, and the agents' files are deleted for good. An open PR stays open on GitHub, and work you put into your folder stays there.

There is no way to undo any of these.

## Claude Code's controls

- **Model and effort.** Choose them for each agent while you check the plan, or at any time in the agent's panel. A running agent switches with its next step. "Model for everyone" sets the whole team, and agents that main adds later get the same as main.
- **Usage.** The bottom left shows how much of your Claude plan is used and when each limit starts again. "Claude usage" shows what each agent used. The numbers come with Claude's answers, so they are as new as the last one.
- **Memory.** The agent's panel shows how full its memory (context) is and with what. "Compact" shortens the conversation to a summary. "Clear memory" starts it again from nothing.
- **Commands.** Type `/` in the message field. `/compact` goes to main, and `@qa /compact` to qa. You see the commands Claude Code really has in this project, and the answer comes back as a message. Some are left out: those that need a real terminal, cost extra, or start agents this app couldn't show or stop.
- **Session.** "Open session" in the agent's panel shows everything one agent reads, writes, and does, in order, with a message field for it.

## Settings

Optional, in `~/Library/Application Support/Agents Platform/settings.json`. These are the defaults:

```json
{
  "port": 4747,
  "maxOpenAgents": 5,
  "containerMemory": "6g",
  "circleLimit": 10,
  "maxTries": 3,
  "blockedMinutes": 10
}
```

- `claudeFolder`: see "Log in to Claude" in the README. Not set by default.
- `port`: where the first project opens. Each other project gets the next free one, and keeps it.
- `maxOpenAgents`: agents that may work at the same time in one project. Each needs about 1 GB.
- `circleLimit`: messages two agents may exchange without a commit before they are paused and you are asked.
- `maxTries`: failed tries in a row before you are asked.
- `blockedMinutes`: how long an agent may wait for another before you are asked.

## Where things are

- Chats, plans, prompts, and history: `~/Library/Application Support/Agents Platform/projects/`, with a folder for each project. It belongs to the place of your project's folder, so a project that you move or rename starts empty.
- An `app.sqlite` next to `projects` is from an older version, which kept all projects together. Each project copies its part when you first open it, and the old file stays as it was.
- The code agents work on: a Docker volume for each project, named `agents-platform-<project>`.
- The app's own copies of your projects' code: `repositories/`, next to `projects`. A project without GitHub has a second one there, ending in `-folder.git`, with the versions of your folder that agents got.
- Secrets: your Mac's Keychain.

## How it stays safe

- Your folder changes only when you choose "Put it in my folder", which exists only for projects that are not on GitHub.
- Agents have full permissions, but only inside their Docker container. They don't have your files, your GitHub login, or control of Docker.
- The app pushes only to its own `agents/...` branches. It never force-pushes, never pushes to your main branch, and has no code that can merge.
- The app listens only on your Mac, and every request needs the key from the link. An agent can't press your buttons.
- Agents can use the internet, and they can read the Claude login they run with and the project's environment values. **Use test keys, never production ones.**
- Comments on GitHub from anyone but you reach agents only if you forward them.

## Known limits

- A message that starts with a command's name, such as `/usage page is slow`, runs that command. Start with another word if you mean it as text.
- One task is built at a time in each project. A finished PR can wait for review while the next task is built.
- Agents run on Linux, so they can't build Mac or iPhone apps, or start Docker containers.
- The map shows connections for TypeScript, JavaScript, and Python. Files in other languages are shown without lines.
- GitHub is checked about once a minute, so comments and merges show up with a short delay.
- Agents that work on one project share its container. They have separate copies of the code, but nothing stops one from reaching the others' files and programs. So an agent that was misled by harmful text could fake another agent's review, or a check result. "Checks passed" and "qa agreed" help you, but they don't replace your own look at the PR and GitHub's own checks.
- A check that already fails without the change can't show whether the change is fine. It doesn't stop the PR, but main is asked to compare both outputs, and the PR page shows them next to each other.

## If something goes wrong

- **The app or your Mac stopped.** Run `agents` in the project again. All messages are there, agents are paused, and "Resume all" continues them. The app checks which messages each agent really got, so none is lost or sent twice. Checks that were cut off run again.
- **Docker isn't running.** The app says so, tries again every 10 seconds, and continues by itself.
- **Claude's usage limit is reached.** Agents pause. Choose "Resume all" when it is over.
- **A project's Docker volume was deleted.** The code is copied again, with the commits the app had already checked. Newer work and the agents' memory are lost, and main is told to have the work done again.
