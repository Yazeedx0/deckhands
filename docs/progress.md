# Progress

Design: `docs/superpowers/specs/2026-12-25-agent-team-workspace-design.md`

The owner asked on 2026-12-25 to finish the whole build without stopping for
questions. No commits yet: the owner hasn't asked for any.

## Needs the owner

- A small GitHub repository for the last test: opening a real PR, and merging it.

## Steps

"Built" means it works in tests with real containers, a real browser, and the real
Claude Code with scripted answers. On 2026-12-25 a team of three real agents also took
a small task from request to PR, through a crash, a fix the owner asked for, and the
merge. GitHub was a local stand-in, so no PR has been opened on the real one yet.

- [x] 1. Proofs: all pass with the owner's own Claude login
- [x] 2. Built: one project, main agent, live saved chat, restart and resume
- [x] 3. Built: plan and team card, prompts, several agents, mentions, blockers, pause and stop
- [x] 4. Built: working copies, checks, reviewers, push, and PR
- [x] 5. Built: PR page
- [x] 6. Built: GitHub comments, failed checks, usage limits, failure handling
- [x] 7. Fixed what the two code reviews found. One finding can only be documented:
  agents of one project share a container (docs/guide.md, "Known limits")
- [ ] 8. The run with real agents: done with a stand-in for GitHub. Left: a real PR
- [x] 9. Built: Claude Code's controls for each agent (model, effort, usage, memory, commands,
  and its session), asked for by the owner on 2026-12-25. Also tried with a real login
- [x] 10. Built: `agents` opens the project of the current folder, each project on its own,
  asked for by the owner on 2026-12-25
- [x] 11. Built: deleting messages and tasks, asked for by the owner on 2026-12-25
- [x] 12. Built: projects that are not on GitHub, also without any commit, asked for by the
  owner on 2026-12-25
