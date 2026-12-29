# Daily Triage

**Only what needs you.**

![A short clip of the sample board: four lanes of work, a card cleared, its minutes banked, and what was set aside and why](docs/board.gif)

Daily Triage reads your open ClickUp tasks and the Slack messages waiting on you, and puts them on one page, in order. It has four lanes: who you owe a reply, what needs a time, who to nudge, and what is yours to do. Everything else is set aside, with the reason next to it, so you can check what it left out.

What is due today comes first, then people waiting on you, then what is urgent or overdue. Old overdue tasks do not bury your day: anything more than a week late, not urgent and with nobody waiting goes into one row called Still real?, where you can click Done, or Not today to pick a day.

Click Done and the task closes in ClickUp. Each card you clear also banks a fixed credit for the finding and deciding.

It runs on your computer. It never sends a message. The only thing it changes is a task's status, when you click Done or Undo.

## See it in a minute

You need [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 20.12 or newer. No account and no key.

```
git clone https://github.com/xBoundAI/daily-triage
cd daily-triage
npm start
```

Your browser opens a sample board. Every name on it is made up. Click Done on a card and watch the time go up. If it does not open, go to http://localhost:4545.

## What the buttons do

- **Done** closes the task in ClickUp, using that list's own done status, then clears the card and banks minutes: 8 for a booking, 5 for a reply, 3 for a follow-up, 2 for the rest. These are fixed credits for the finding and deciding, not a measurement. If ClickUp does not confirm, the card stays, nothing is banked, and you see why.
- On a Slack card, **Done** clears the card and banks its minutes. Slack is not changed. If a new message arrives, the card comes back. Once you reply in Slack, the card leaves by itself at the next refresh.
- If a task is reopened or changes in ClickUp, its card comes back. Its credit stops counting until you clear it again.
- Each lane shows five cards, with a button for the rest.
- Set-aside cards have **Done** too. It banks 2 minutes.
- **Not today** moves the card to Set aside until the day you pick. It banks nothing.
- **Undo** reverses either one. For Done, it puts back the status the task had. If someone has moved the task since, it leaves the task alone and says so. You can undo a Done until midnight or until you close Daily Triage.
- **Copy my day** copies the board as plain text for Slack or email. If a source failed, the text says so.

To clear cards on the board only and never change ClickUp, put `DAILY_TRIAGE_DONE=board` in `.env`. The sample board changes nothing.

To see banked time as money, put what an hour is worth to you after `DAILY_TRIAGE_HOURLY_RATE=` in `.env`.

## See your own work

1. Stop Daily Triage with Ctrl+C. In the same folder, make your settings file.

   Windows:

   ```
   copy .env.example .env
   ```

   Mac or Linux:

   ```
   cp .env.example .env
   ```

2. In ClickUp, click your avatar, then Settings, then ClickUp API. On the API tokens tab, click Create token and name it Daily Triage. Make a new one even if you see others, and leave those alone: other tools may be using them.
3. Copy the token. Open `.env` in any text editor, paste it after `CLICKUP_TOKEN=`, and save.
4. Run `npm start` again.

You will see the open tasks assigned to you, sorted by plain rules: due dates, priorities and who spoke last. A task is set aside if nobody is waiting and it is not due in the next seven days, or has no date and is not marked high or urgent. Press Refresh to read them again. It does not refresh by itself.

## Add Slack (optional)

This shows direct messages and group messages where someone else wrote last. Daily Triage can only read them. It cannot post, reply or mark anything as read. On a work account, your company may need to approve the app first.

1. [Open this link](https://api.slack.com/apps?new_app=1&manifest_json=%7B%22display_information%22%3A%7B%22name%22%3A%22Daily%20Triage%22%2C%22description%22%3A%22Shows%20the%20messages%20waiting%20on%20you%2C%20on%20your%20own%20computer.%20It%20only%20reads.%22%7D%2C%22oauth_config%22%3A%7B%22scopes%22%3A%7B%22user%22%3A%5B%22im%3Aread%22%2C%22im%3Ahistory%22%2C%22mpim%3Aread%22%2C%22mpim%3Ahistory%22%2C%22users%3Aread%22%5D%7D%7D%2C%22settings%22%3A%7B%22org_deploy_enabled%22%3Afalse%2C%22socket_mode_enabled%22%3Afalse%2C%22token_rotation_enabled%22%3Afalse%7D%7D). It fills in a small Slack app of your own, with read access only. Slack will note that a 3rd party made it. That is us. Pick your workspace, click Next, check the list, then Create.
2. Install the app to your workspace and allow it.
3. In the app's settings, open OAuth & Permissions and copy the User OAuth Token. It starts with `xoxp-`.
4. In `.env`, paste it after `SLACK_TOKEN=`, save, and run `npm start` again. No `.env` yet? Do step 1 of See your own work first. If your `.env` has no `SLACK_TOKEN=` line, add one at the end.

To read the settings first, open `slack/manifest.json`. The other two links are `slack/manifest-with-mentions.json` and `slack/manifest-with-channels.json`.

**Mentions in public channels** are separate, because they need more access: the token can then search every public channel in the workspace. To add them, use [this link](https://api.slack.com/apps?new_app=1&manifest_json=%7B%22display_information%22%3A%7B%22name%22%3A%22Daily%20Triage%22%2C%22description%22%3A%22Shows%20the%20messages%20waiting%20on%20you%2C%20on%20your%20own%20computer.%20It%20only%20reads.%22%7D%2C%22oauth_config%22%3A%7B%22scopes%22%3A%7B%22user%22%3A%5B%22im%3Aread%22%2C%22im%3Ahistory%22%2C%22mpim%3Aread%22%2C%22mpim%3Ahistory%22%2C%22users%3Aread%22%2C%22search%3Aread.public%22%5D%7D%7D%2C%22settings%22%3A%7B%22org_deploy_enabled%22%3Afalse%2C%22socket_mode_enabled%22%3Afalse%2C%22token_rotation_enabled%22%3Afalse%7D%7D) in step 1 instead, and put `yes` after `DAILY_TRIAGE_SLACK_MENTIONS=`.

**Channels you name, private ones included**, need the third link. Use [this link](https://api.slack.com/apps?new_app=1&manifest_json=%7B%22display_information%22%3A%7B%22name%22%3A%22Daily%20Triage%22%2C%22description%22%3A%22Shows%20the%20messages%20waiting%20on%20you%2C%20on%20your%20own%20computer.%20It%20only%20reads.%22%7D%2C%22oauth_config%22%3A%7B%22scopes%22%3A%7B%22user%22%3A%5B%22im%3Aread%22%2C%22im%3Ahistory%22%2C%22mpim%3Aread%22%2C%22mpim%3Ahistory%22%2C%22users%3Aread%22%2C%22channels%3Aread%22%2C%22channels%3Ahistory%22%2C%22groups%3Aread%22%2C%22groups%3Ahistory%22%5D%7D%7D%2C%22settings%22%3A%7B%22org_deploy_enabled%22%3Afalse%2C%22socket_mode_enabled%22%3Afalse%2C%22token_rotation_enabled%22%3Afalse%7D%7D) in step 1 instead, and list the channels after `SLACK_CHANNELS=`, by name or id, split by commas: `team-ops, deals`. When someone else has posted in one since your last post there, it gets one card, and a post that mentions you comes first. Bots are left out. To count a bot in a channel, name that channel after `SLACK_BOT_CHANNELS=` too. **If your own agents or automations post in a channel, even under your name, put it in `SLACK_BOT_CHANNELS=`:** there every app post counts, and only a post you typed clears it. If a name is not found, or a channel cannot be read, the board says so.

**This lets the token read every channel you are in, private ones too.** Daily Triage only reads the ones you name, but anyone who gets the token could read them all. The third link does not include mentions. For both, add `search:read.public` under User Token Scopes in the app's OAuth & Permissions page.

What it reads: up to 40 conversations, the last 14 days. Named channels are read first, and count inside those 40. In a named channel it reads replies in up to 10 threads that you started, joined, or that mention you, and says how many it skipped. It does not read replies in other threads, or channels you did not name. If it leaves conversations out, the board says so.

## Add AI (optional)

With an AI model, the AI picks the lane and says why. Cards also get a Draft a reply button, which writes a message you can copy. This sends the text of your tasks, and of your waiting Slack messages if Slack is connected, to the model you choose. Use it only for work you are allowed to share.

The board says where your cards go, and names the model once it has answered. Use Claude or another model, not both. If both are filled in, nothing is sent to either.

### Claude

1. Install the one package it needs:

   ```
   npm install
   ```

2. Create a key at [platform.claude.com](https://platform.claude.com). Use is billed to that account.
3. In `.env`, paste it after `ANTHROPIC_API_KEY=`. To spend much less, change `DAILY_TRIAGE_MODEL` to `claude-haiku-5-5`.
4. If your ClickUp token can see more than one workspace, put one in `CLICKUP_WORKSPACE_ID`. Until you do, nothing goes to any AI, and the board lists the numbers to pick from.
5. Run `npm start` again.

### Another model, with your own key

This works with services and programs that take OpenAI-format requests. There is nothing to install for it. In `.env`, leave `ANTHROPIC_API_KEY` blank and fill in:

- `AI_URL`: the web address.
- `AI_KEY`: your key for that service. It is sent to that address and nowhere else.
- `AI_MODEL`: the model's name, copied from the service.

Then do steps 4 and 5 above. These addresses come from each one's own guide. We have tried OpenRouter. We have not tried the others yet:

| Service | `AI_URL` |
| --- | --- |
| [OpenAI](https://developers.openai.com/api/docs/models) | `https://api.openai.com/v1` |
| [Google Gemini](https://aistudio.google.com/docs/openai) | `https://generativelanguage.googleapis.com/v1beta/openai` |
| [OpenRouter](https://openrouter.ai/docs/api/reference/overview) | `https://openrouter.ai/api/v1` |
| [Mistral](https://docs.mistral.ai/api/endpoint/chat) | `https://api.mistral.ai/v1` |
| [Ollama](https://docs.ollama.com/api/openai-compatibility), on your computer | `http://localhost:11434/v1` |
| [LM Studio](https://lmstudio.ai/docs/developer/openai-compat/chat-completions), on your computer | `http://localhost:1234/v1` |

A model on your own computer usually needs no key, so leave `AI_KEY` blank. Your cards then go only to that program. If you pick a cloud model inside it, it sends them on. Addresses must start with `https`, except on this computer.

Small models sort less well, and slow ones may not finish. A card too long for a model on your computer to read whole is not sent. Plain rules sort it, and the board says so.

After two minutes the board stops waiting for any AI, Claude included. It shows what is done, sorts the rest by plain rules, and says so. Refresh carries on from there.

Unchanged cards are not sent again that day while Daily Triage stays open.

## What works

"Tested" means we ran it ourselves against the real service. A stand-in is a fake version of the service that we wrote.

| Connection | Status |
| --- | --- |
| Sample board, Done, Not today, Undo, Copy my day | Tested on Windows with Node 24 and Chrome |
| ClickUp, reading your tasks | Tried on one real account |
| ClickUp, closing a task with Done, and Undo | Tried on one real account, with one task. Repeating tasks, unusual statuses and more than one workspace are not tested yet |
| ClickUp, wrong token | Tested. The board says the token was refused |
| Claude, sorting and drafts | **Not tested yet with a real key.** Checked against a stand-in |
| Claude, wrong key | Tested. Claude's refusal is reported |
| Another AI model, sorting and drafts | Tried on one real account, through OpenRouter with the model `openrouter/free`. It sorted 6 of 6 made-up cards in 37 seconds and wrote one draft. **Other services, and models on your own computer, are not tested yet** |
| Another AI model, wrong key | Tested with OpenRouter. The board says the key was refused |
| Another AI model, too busy to answer | Seen with one free model on OpenRouter, `z-ai/glm-5.3:free`. Plain rules sorted the cards, and the board said so |
| Mac and Linux | Not tested yet |
| Slack, direct and group messages | Tried on one real account: it connected, read the conversations and correctly found nothing waiting. **A waiting message showing up, or leaving after a reply, is not tested yet with a real account.** Checked against a stand-in |
| Slack, mentions in public channels | **Not tested yet with a real account.** Checked against a stand-in |
| Slack, channels you name, private ones included | Tried on one real account, with private channels: posts from apps showed as cards, and a card left when the owner typed in that channel. **A post from another person showing up is not tested yet with a real account.** Checked against a stand-in |
| Gmail | Not connected yet. [The rules for adding it](docs/add-a-source.md#gmail) |
| Calendars | Not included |

## When something breaks, it says so

A quiet board should mean a quiet day. So when Daily Triage misses something, the board tells you:

- If ClickUp or Slack does not answer, you see that at the top, and the other one still shows. If it answered earlier, you see that older list and its time. If it refuses your token, its old list is cleared.
- If some Slack conversations fail to load, or there are too many to read, it says how many.
- If comments fail to load, or there are too many tasks to read, it says so. Those tasks are marked "Comments not read". Set aside and Still real? each say how many of theirs were not read, because someone could be waiting there.
- If the AI fails, is too slow, or skips a task, the task stays and plain rules sort it.
- Past 500 open tasks in a workspace, it reads the 500 updated last and up to 500 due within 8 days of today, and says the rest are missing.
- A task that is overdue, due within seven days, or marked high or urgent is never set aside unless you push it yourself, whatever the AI says. If it is more than a week late, not urgent and nobody is waiting, it is in Still real?, with its count always showing. If you push a late or urgent one, Set aside still shows that it is late or urgent.
- If the file with your banked time is damaged, it says so and leaves the file alone.

## Your data

- Your tokens and key stay in `.env` on your computer. Git ignores that file.
- Daily Triage reads from ClickUp, and sends it one kind of change: a new status for a task on your board, when you click Done or Undo. Your token itself can do more, so treat it like a password.
- Daily Triage only reads from Slack. The token's permissions are read only too: your direct and group messages, and people's names. If you add mentions, it can also search every public channel in the workspace. If you add named channels, it can read every channel you are in, private ones too. Anyone who gets that token could read all of that, so treat it like a password.
- Without an AI in `.env`, your tasks and messages go nowhere. A key set elsewhere on your computer is ignored.
- With one, each task's id, name, description, status, priority, due date and creator go to Anthropic, or to the address in `AI_URL`, with its latest three comments, their authors and dates. For Slack, each waiting message goes, with up to two before it, their authors and dates.
- Daily Triage saves one file, `.data/daily-triage.json`, which Git ignores. For a cleared card it holds the card's id, lane, minutes, the date, when it last changed, and the two status names Undo needs. For a pushed card, the id and the date. No task or message text. Delete it to start from zero.
- Your tasks and messages themselves are never saved. Close Daily Triage and its copy is gone.
- The page answers only on your own computer, and other websites cannot read it. Other programs you run on that computer could, and could click Done. There is no tracking.

Tasks and messages are written by other people, and someone could write one that tries to trick the AI. The AI has no tools here, so it can only choose lanes and write text. Each Slack message is sorted in a request of its own, so it cannot change any other card. It could still get its own card set aside, where you can see it. Each draft is written from one card alone. ClickUp tasks are sorted up to 25 together, so a trick in one could affect the lane or reason of another. It cannot set aside a task that is overdue, due within seven days, or marked high or urgent. Read a draft before you send it.

## Make it yours

| To change | Edit |
| --- | --- |
| How the AI sorts | `prompts/sort.md` |
| How the AI drafts | `prompts/draft.md` |
| The minutes for each lane | `public/day.js` |
| The lanes and the plain rules | `public/lanes.js` |
| The look | `public/style.css` |
| The sample | `public/sample.js` |
| What gets read from ClickUp, and how a task is closed | `lib/clickup.mjs` |
| What gets read from Slack | `lib/slack.mjs` |
| To add another source | [docs/add-a-source.md](docs/add-a-source.md) |

`npm run demo` shows the sample even when `.env` is filled in. `npm test` runs the tests.

The `public` folder is a complete static page. Put it on any web host and it shows the sample board. It cannot read anyone's tasks from there.

## License

The code is MIT. The Daily Triage and xBound names and logos are not part of that license. The Archivo and Inter fonts come with their own open license, in `public/fonts`. Made by [xBound](https://xbound.ai).
