# Deckhands as open source: design

Date: 2026-12-25. Status: waiting for the owner's approval.

Items marked **(my call)** were filled in by Claude and can be changed.

## 1. What this is and why

Agents Platform becomes **Deckhands**, an open source app that anyone with a Mac
can start with `npx deckhands`. The owner asked for three things: an easy setup
with npx, a new name, and a README.

### Goals

1. `npx deckhands` in a project's folder opens the app, with nothing to clone or link.
2. If something is missing, the first start says what, and how to fix it.
3. People use their own Anthropic API key.
4. The README makes a stranger understand the app and get it running.
5. The owner's existing chats and projects still open after the rename.

### Not in this version

- Linux and Windows. The app needs the Mac's Keychain.
- Signing in with a Claude plan. It can come back if Anthropic confirms a way.
- Bedrock and other cloud providers.
- A spending limit in the app. The README explains the one in Claude Console.

### This fails if

- It works in the repository but not when installed from npm.
- Someone is surprised by an API bill.
- The owner loses a chat, or a key ends up in the repository or the package.

## 2. Approaches

**Signing in.** Picked by the owner: an API key only.

- *API key.* Anthropic's rules point developers to it. It is paid by use.
- *Claude plan, as today.* Cheaper for people who have one, but the rules say other
  developers' apps may not store plan logins or send requests through them.
- *People sign in to Claude Code inside the container.* Perhaps allowed, but not
  clear. It needs an answer from Anthropic first.

**The package (my call).** One compiled package.

- *Compile the server to JavaScript, build the page, publish both.* Needed because
  Node doesn't run TypeScript from an installed package.
- *A small installer that clones the repository.* Needs pnpm and a build on every
  Mac, and more can go wrong.
- *One bundled file.* It would copy Anthropic's SDK into our package, and its license
  is not an open source one. As a normal dependency, it comes from Anthropic.

## 3. The name

| Now | Then |
|---|---|
| Command `agents` | `deckhands` |
| `Library/Application Support/Agents Platform` | `Library/Application Support/Deckhands` |
| Docker `agents-platform-<project>`, `agents-platform/agent` | `deckhands-<project>`, `deckhands/agent` |
| Keychain `agents-platform-<name>` | `deckhands-<name>` |
| `AGENTS_PLATFORM_...`, cookie `agents_platform` | `DECKHANDS_...`, `deckhands` |

The page's title and the name in the sidebar change too. Git branches stay
`agents/...`, because open tasks use them **(my call)**.

**Existing data (my call).** Only the owner has any, so the public app gets no code
for it. A script that is not published copies the app's folder, Docker volumes, and
saved project values to the new names, and removes `claudeFolder` from the settings.
It refuses to run while a project is open. The old data stays as a backup until the
owner deletes it. System packages that agents installed outside the volume are not
copied.

## 4. The API key

- It is kept in the Keychain and reaches agents as `ANTHROPIC_API_KEY`, through the
  environment and never on a command line. It is hidden in saved activity, as tokens
  are today.
- `deckhands --key` replaces it. **(my call)**
- An `ANTHROPIC_API_KEY` that is already set in the terminal is not used, so nobody
  is billed by accident. **(my call)**
- `claude-login.ts`, the `claudeFolder` setting, and the saved plan token are removed.
- The plan's limits disappear from the page. The usage page shows each agent's
  estimated cost instead of what it would be "worth".
- A rejected key, empty credit, and rate limits each pause the agents with a message
  that says what to do.

Agents can read the key they run with, as they can read the login today. The README
recommends a separate key in its own workspace, with a spending limit.

**This also applies to the owner:** after the change, their own agents are paid by API
use and no longer by their Claude plan.

## 5. The first start

Checks run in this order, and each failure says how to fix it:

1. A Mac, with Node 24 or newer.
2. Git is installed.
3. Docker is installed. If it isn't running, the app waits for it, as it does today.
4. An API key is saved. If not, the terminal asks for it without showing it, checks
   it with a request that costs nothing, and saves it.

```
$ npx deckhands

  Deckhands needs an Anthropic API key. Your agents' work is billed to it.
  Create one at https://platform.claude.com/settings/keys

  API key (hidden): 
  Saved in your Keychain.

  shop is open in your browser: http://127.0.0.1:4747/?key=...
```

If there is no terminal to ask in, it stops and says to run `deckhands --key`. A
GitHub login is only mentioned when a project is on GitHub.

## 6. The package

- Name `deckhands`, version `0.1.0`, for macOS and Node 24 or newer.
- It contains only the command, the compiled server, the built page, the Dockerfile,
  the README, and the license. Tests and docs stay out.
- In the repository, the command still runs the source directly, so development stays
  as it is.
- The agents' image is built again when its Dockerfile changes in a new version. Today
  only a new Claude Code version does that. **(my call)**
- The first download is about 340 MB unpacked, nearly all of it the Claude Code
  program that comes with Anthropic's SDK. The app doesn't use that copy, but npm
  gives a package no way to leave it out.

## 7. The README and the repository

The README has, in this order: one sentence and a screenshot, what you need, quick
start, how it works, what it costs, safety, known limits, settings, problems,
development, and license. It says plainly that the app is for Mac only, runs Claude
Code, and is not made or approved by Anthropic. The screenshot comes from the
browser tests' made-up project, never from a real one.

- `LICENSE`: MIT, held by "Deckhands contributors". **(my call)**
- `docs/progress.md` stays on this Mac and out of Git, because it is a private work
  log. **(my call)**
- `/Users/yaz` in the tests becomes a neutral name.

## 8. Before it is public

1. Type checks, and the unit, browser, and Docker tests pass.
2. The packed package is installed in an empty folder and started from there, with an
   empty app folder.
3. The files that would be published are listed and searched for secrets.
4. A small task runs with a real API key. It costs the owner a little.
5. That task opens a real PR on GitHub, which this app has never done outside tests.
6. The owner says yes to each of these on its own: the first commit, the GitHub
   repository, and the npm release. Commits show the author's email address to
   everyone, so the owner chooses that address first.

The npm release needs the owner to sign in to npm. The name is only certain once the
package is published.

## 9. Left to the builder

How the server is compiled, how the parts of the first start are divided into files,
and the exact words on the screen.
