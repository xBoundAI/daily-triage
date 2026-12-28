# Add a source

A source is anywhere work waits on you. ClickUp and Slack are the two that exist. `lib/slack.mjs` is the shorter one to copy from.

## The rules

1. Read only, with the smallest access the service offers.
2. It never sends anything. A draft is text to copy.
3. If it did not report, the board says so. Throw a `SourceError` in plain words. If only part of it loaded, or you stopped at a limit, return a note.
4. If strangers can write to it, each message goes to Claude in a request of its own.
5. In the README, list it as not tested until someone has run it with a real account.

## How it plugs in

Write one file in `lib` with a function that returns `{ tasks, notes }`. Then add an entry to `feeds` at the top of `createLiveBoard` in `lib/board.mjs`:

```js
{
  name: 'Slack',
  nouns: ['message waiting', 'messages waiting'],
  together: false, // each card goes to Claude in its own request
  read: () => readSlack({ token, fetchImpl }),
}
```

The rest is done for you: sorting, Done, Not today, Banked Time, drafts, and saying what did not report. Without `close` and `reopen`, Done only clears the card. Read the new settings in `server.mjs`, and add the name to the "Not connected" list in `build`.

Each task needs:

| Field | What it is |
| --- | --- |
| `id` | Unique across all sources, and the same on every read. Start a new source's ids with its name, as Slack does (`slack-...`). ClickUp's are used as they come |
| `name` | The line on the card |
| `from`, `place` | Who it is from, and where it sits |
| `url` | An https link that opens it |
| `updated` | When it last changed, in milliseconds. A cleared card comes back when this moves |
| `comments` | Newest first: `{ from, mine, at, text }` |
| `commentsRead` | `false` if they did not load |
| `waiting` | `true` if someone else wrote last. These come right after what is due today |
| `description`, `status`, `priority`, `due` | Empty text or `null` if it has none |

Set `refused = true` on the error when the service no longer accepts the token. The board then drops its old copy.

## Gmail

Gmail is not connected yet. These are the rules for whoever adds it, us included.

1. Use Google sign-in with the read-only scope, `gmail.readonly`. No app passwords, not even as a shortcut: one opens the whole mailbox, and many work accounts do not allow them.
2. Each person makes their own Google Cloud project and sign-in. No shared one, and nothing goes through a server of ours.
3. Show a thread only when the last message is from someone else and is addressed to you. Leave out newsletters and other bulk mail.
4. One thread per request to Claude, with a limit per refresh that the board shows.
5. Never send, label, archive or mark as read.
6. If the sign-in has ended, say so on the board. Do not show an empty inbox.

Prove the sign-in first. For an app in Google's testing mode, a sign-in ends after seven days. Google [describes a personal use mode](https://support.google.com/cloud/answer/15549945) for your own account. We have not tested whether that avoids the seven days. A board that loses email every week is worse than one without email.
