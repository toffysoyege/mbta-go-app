# Setting up the overnight routine

The agent runs on your own computer with your existing Claude Code login. No API key is needed.

## Before the first night

1. Put this folder under git: `git init`, commit everything, and name the branch `main`.
2. Copy `.env.example` to `.env` when Phase 1 creates it, and add `MBTA_API_KEY` before Phase 3.
3. Optional: save the spec review doc as `docs/SPEC-DETAILED.md`. In the doc, use Export, then Markdown.
4. Do one supervised run while you are awake: start Claude Code in this folder and paste the contents of `nightly-task.md`. Approve or fix anything it asks for. Check `/permissions` to confirm the rules in `.claude/settings.json` loaded.

## Option A: Claude desktop app

1. In the Code tab, open Routines, then New routine, and choose Local.
2. Folder: this project. Turn on the worktree toggle.
3. Instructions: paste the contents of `nightly-task.md`.
4. Schedule: Daily, for example 1:00 AM.
5. Click Run now once and choose "always allow" for each tool it asks about.
6. In settings, turn on Keep computer awake. Keep the app open and the laptop plugged in with the lid open.

## Option B: terminal and cron (Mac or Linux)

Run `crontab -e` and add one line, changing the folder path:

```
0 1 * * * cd ~/MBTA && claude -p "$(cat nightly-task.md)" >> ~/live-t-map-cron.log 2>&1
```

On Windows, use Task Scheduler with the same command. The computer must be awake at the scheduled time.

## Each morning

1. Read the newest file in `docs/nightly/`.
2. Review the `nightly/` branch: `git diff main...nightly/<date>-<name>`.
3. If it looks right, merge it yourself. Answer any questions from the report in the next item's notes in `docs/PLAN.md`, or by editing a decision's status there.

School accounts often have weekly usage caps. One task per night keeps a single run from using them up.
