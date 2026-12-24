# RecallTree

Open [RecallTree](http://127.0.0.1:4178), choose one or more folders in **Weekly plan**, then select **Apply now**. For a future plan, use **Next week**. Weeks start on Monday in your configured timezone. Your choices carry over until you change them.

RecallTree starts with a read-only index of your configured Obsidian vault. Direct recall is available as soon as the index is ready. Pi builds the checked folders into a more detailed path over time using your existing provider setup. Go to **Settings** to choose a model, switch on bonus questions or refresh the vault. When a compatible model is unavailable, you can still review questions built directly from the notes.

**Daily review** starts or resumes the current session. Use **Space** to reveal the answer and **1–4** to rate your recall. Answers link to the source in Obsidian. A correct answer can unlock a dependent concept immediately. FSRS schedules the next check based on the rating and previous reviews. In **Learning path**, select a concept to see its source, due date and recent ratings, or to edit its connections.

## Daily reminders

The daily reminder defaults to **20:00** in your configured timezone, with a target of **five questions**. A Friday reminder opens the weekly planner. A notification can start the review, be dismissed or be snoozed for 30 minutes. The systemd timer checks once a minute. Reminder delivery resumes when SwayNC becomes available in your desktop session.

Review data and settings are stored in `~/.local/share/recalltree/study.sqlite` by default. Hosted Pi models receive relevant excerpts from the checked roots when generating study material. RecallTree uses Pi without agent tools or saved sessions.

## Pi usage

When Pi reports token usage while RecallTree is open, a popup shows the new count. Select it to open **Pi usage**. The dashboard shows token totals in pie charts by model, purpose and token type. Its activity table lists the time, note, model and token counts for each reported response, including reported usage from retries.

Usage history starts when tracking is installed. Counts come from Pi's provider reports. Ordinary reviews reuse the saved questions and answers in SQLite.

## Configuration

Copy the example from the project directory and edit the new `.env` file.

```bash
cp .example.env .env
```

| Variable | What to put in it |
|---|---|
| `RECALLTREE_VAULT` | Required. The root folder of your Obsidian vault. Use an absolute path, a path starting with `~/`, or a path relative to the project. Quote paths containing spaces. |
| `RECALLTREE_PI` | Use `pi` if it is on the application's `PATH`. Otherwise, use the executable path reported by `command -v pi`. |
| `RECALLTREE_TIMEZONE` | An IANA timezone such as `Asia/Tehran`, `Europe/Berlin` or `America/New_York`. When omitted, RecallTree uses the system timezone. This affects reminders, review dates and weekly plans. |
| `RECALLTREE_REMINDER_TIME` | The default daily reminder in 24-hour `HH:MM` format. An hour saved in **Settings** takes precedence. Saving the same hour as the configured default returns to using the default. |
| `RECALLTREE_PREFERRED_SUBJECT` | Optional. A folder path relative to the vault, such as `Mathematics/Linear Algebra`. It sets the initial graph subject before you select study roots. |

RecallTree loads `.env` from the project directory at startup. Variables already set in the process environment take precedence. Restart the app after editing the file. For the systemd installation, run `systemctl --user restart recalltree.service`. Git ignores `.env`.

## Development

Requires Node.js 24+ and pnpm. From `~/Projects/RecallTree`:

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
pnpm test
pnpm build
bash setup/install-services.sh
```

For a development run, `RECALLTREE_DATA` selects a separate data directory and `RECALLTREE_PORT` sets the backend port.

```bash
systemctl --user status recalltree.service recalltree-reminders.timer
journalctl --user -u recalltree.service -u recalltree-reminders.service -n 40
```

