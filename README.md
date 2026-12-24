# MPEG-V

A growing file toolbox for the web and Discord. The bot works with image, audio,
video, PDF, archive and text attachments. The web workspace converts and resizes PNG, JPEG
and WebP images, converts audio and video, works with PDFs, archives and text files
locally. It can run as a Discord Activity with the same tools and an explicit
sharing dialog. Browser conversion never uploads file contents or requires sign-in.

## Run locally

Use Node **24.15 or newer in the 24.x line** for the website, Deno **2.7.7 or newer** for the bot
and worker, and FFmpeg plus FFprobe on the worker's PATH. The web Docker image
pins Node 24.19.0; the Deno Docker images pin Deno 2.7.7.

```sh
cd apps/web
npm ci
npm run dev
```

The website listens on `http://127.0.0.1:3100`. All browser tools work without
account credentials or a conversion worker. Copy `.env.example` to `.env` to configure Discord sharing.
Keep all secrets out of version control.

```sh
cd apps/serve
# Copy .env.example to .env and set API_TOKEN.
deno task dev
```

The worker listens on port 3000. Existing bot deployments continue to use
`STREAM` and `API_TOKEN` with `POST /generate`. The web gateway uses
`POST /tools/audio-to-video`, forwarding raw audio bytes with the worker's token.
Neither conversion endpoint accepts unauthenticated requests. These endpoints
remain available for service clients; the browser workspace does not call them.

## Applications

| Path | Responsibility |
| --- | --- |
| `apps/web` | Nuxt landing page, browser image tools, Discord Activity and authenticated gateway |
| `apps/serve` | Bounded file processing and translation session tracking |
| `apps/bot` | Discord slash commands, message and user menus, settings panels and automatic audio conversion |
| `apps/hooks` | Ed25519 request verification, signed ping responses and Discord's install events |
| `apps/mpeg-v` | Shared types and service helpers |

## Browser tools

| Tool | Supported work |
| --- | --- |
| Images | PNG, JPEG, WebP, GIF, BMP and browser-supported AVIF to PNG/JPEG/WebP; resize, quality, rotation, flipping and batches |
| Audio to video | Local MP4 with waveform, filled wave, dots, frequency bars or the classic filled wave with a line; colors, size, frame rate, audio quality and trimming |
| Audio | MP3, WAV, FLAC, OGG Vorbis and M4A output; extract the first audio track from video; optional loudness normalization |
| Video | MP4, WebM and animated GIF output; resize, quality, trimming, remove audio, PNG/JPEG frame capture |
| PDF | Merge, select/reorder/duplicate pages, split into individual PDFs, rotate selected pages, images to PDF, PDF to PNG/JPEG, embedded text extraction |
| Archives | Create ZIP, extract ZIP, GZIP compression/decompression, bundle any multi-file results; safe and unique download names |
| Text and data | JSON formatting/minification, CSV/TSV to JSON rows and back, binary Base64, sort/deduplicate lines, LF/CRLF conversion |
| Checksums | SHA-256/384/512 batch reports and optional expected-checksum comparison |

Browser limits: 20 files and 100 MiB total; images and PDFs have a 25 MiB
per-file limit. Images are limited to 24 million pixels. PDF operations accept
200 pages; encrypted PDFs are rejected, and copied pages do not preserve forms,
bookmarks or signatures. Audio clips can be up to 15 minutes, videos 3 minutes
with up to 4K input, and GIFs 20 seconds at a 480-pixel longest edge. All results
are limited to 100 MiB. File size may increase when changing formats.

PDF rendering accepts up to 50 selected pages at 72/144/216 DPI, capped at
12 million pixels per page and 100 million pixels total. Text extraction reads
embedded text, not OCR; layout/reading order depends on the source document.
PDF.js and its worker, fonts, CMaps and decoders are loaded from this site's
versioned assets. No document URL is sent to an external renderer.

ZIP extraction accepts up to 200 entries and 100 MiB expanded data. It validates
the directory, actual streamed expansion and CRC, rejects encrypted, multipart
and ZIP64 archives, and flattens paths for safe downloads. Extracted files are
never previewed as active content. GZIP decompresses one stream to a file; TAR,
RAR and 7z unpacking are not implemented. Text tools accept up to 10 MiB UTF-8;
Base64 encoding also accepts binary. JSON unsafe integer values are rejected.
CSV/TSV preserve cells as strings and include the header row. Table export can
prefix formula-like cells to prevent spreadsheet execution.

Media tools load a self-hosted, versioned FFmpeg WebAssembly engine on demand
(about 31 MB). The single-thread build works without cross-origin isolation,
including environments where SharedArrayBuffer is unavailable. PDF and ZIP
processing also run in cancellable workers. There is no automatic server
fallback. After loading the engine, processing uses device CPU and memory;
large conversions can be slower on phones. Closing or cancelling terminates
the active worker. No conversion telemetry or file contents are uploaded.

`npm run dev` and `npm run build` copy the pinned engine into the ignored
`apps/web/public/vendor/ffmpeg/` and `pdfjs/` directories. Serve these generated assets with the
application; do not commit them. Update `utils/mediaAssets.ts` and `utils/pdfAssets.ts` alongside engine
package upgrades. See [media engine upstream](https://ffmpegwasm.netlify.app/docs/faq/)
for its source, build instructions and codec licenses before distributing builds.

## Bot and service conversion limits

### File commands

| Command | Supported work |
| --- | --- |
| `/file image` | PNG/JPEG/WebP output, resize, rotate and flip |
| `/file audio` | MP3/WAV/FLAC/OGG/M4A, audio extraction, trimming, normalization and waveform MP4 |
| `/file video` | MP4/WebM/GIF, trim, resize, mute and PNG/JPEG frame capture |
| `/file pdf` | Merge up to five PDFs, select/reorder pages, split into a ZIP, rotate and images to PDF |
| `/file archive` | Create ZIP, list entries, extract one named entry, GZIP compression and decompression |
| `/file text` | JSON, CSV/TSV, Base64 and line transformations |
| `/file checksum` | SHA-256/384/512 and expected-hash comparison |
| `/file info` | File size and SHA-256 report |
| `/file cancel` | Cancel your active file job |
| `/generate video` | Waveform MP4 from an audio attachment, with optional one-time look options |
| `/tools`, `/help` | What the bot can do, with buttons for the workspace and settings |
| `/activity` | Launch the file workspace when the Activity is configured |
| `/settings look`, `/settings server`, `/settings auto-convert` | Open the settings panel on that tab |
| `/stats me`, `/stats server` | Usage statistics for yourself or the server |
| `/stats options` | Choose who can see your totals and a server's |
| `/share` | Send a file too large to attach: upload it on the website, and its download link is posted where the command ran |
| `/request` | Ask for a file. Anyone, or one named person, uploads it on the website without knowing MPEG-V |

All commands are registered for server and user installs and work in servers,
direct messages and group chats.

The bot registers its commands when it starts and logs the result, for example
`Commands on Discord: all 22 accepted.` followed by the new and removed ones.
If Discord refuses the list, each command is sent on its own, so one refused
command cannot hold back the others; the log names it with Discord's reason.
A rate limit on the update is logged with how long Discord asks to wait.
Discord allows 200 new commands a day for an application. New commands are
therefore sent one request each, so the ones Discord still takes get through.
When the limit is used up, the log lists the commands that are not on Discord
yet and when the next try is, and the bot adds them as Discord lets them in.

### Message and user menus

Right-click or long-press a message or a person, then **Apps**:

| Entry | On | What it does |
| --- | --- | --- |
| Open in MPEG-V | Message | Opens the message's attachments in the Activity. See [docs/discord-activity.md](docs/discord-activity.md#opening-files-from-a-message) |
| Generate Video | Message | Waveform video for each audio attachment, posted publicly |
| Generate Video (Private) | Message | The same, shown only to you |
| Convert audio | Message | Private format menu for each audio or video attachment: MP3, M4A, OGG, FLAC, WAV or waveform video |
| File info | Message | Size, type and SHA-256 of up to five attachments, shown only to you |
| MPEG-V stats | User | That person's usage, if they share it; your own otherwise |

**Open in MPEG-V** leaves the attachment addresses with the worker for the
person who asked (`PUT /pending-open/{userId}`), then launches the Activity,
which collects them through the website (`POST …/claim`, `GET …/{id}`,
`DELETE …`). These routes need the API token. Records stay in the worker's
memory for at most ten minutes, or three minutes once collected, and are never
written to disk.

### Replies and panels

Every reply uses Discord's message components instead of plain text or embeds.
Videos and images play in the message, other results are attached as a download
card, and short reports such as checksums are shown inline. Replies never
mention anyone.

- **Waveform videos** state the look they used. **Change look** opens a form
  (style, colours, size, frame rate) and converts the same audio again in the
  same message; **Save look as my default** stores that look for the person who
  presses it. Only whoever asked for a video can change its look.
- While a changed look renders, the card says so and its buttons are off. A
  failed render puts the card back and tells only the person who asked.
- **Open in MPEG-V** under a waveform video opens the audio it was made from,
  because every workspace tool starts from the audio. Once the audio can no
  longer be found the video itself is opened. Under any other result it opens
  the result. The bot notes what each result message holds for ten minutes, in
  memory; after that it reads the file addresses from the message's components.
- `/stats me`, `/stats server` and **MPEG-V stats** show a drawn chart with the
  key numbers in words above it. A menu redraws it in place: last 30 days, last
  12 months, all time, by tool, by format, by how jobs started.
- The look tabs of **Settings** show the chosen look drawn over a built-in
  sound, replaced with every change. `DISCORD_ANIMATED_PREVIEW=false` sends a
  still frame instead of a looping picture.
- **Delete** removes a public result, for whoever asked for it or anyone who can
  manage messages. Private replies have **Dismiss**.
- Running file jobs show a **Cancel** button, the same as `/file cancel`.
- **Settings** is a private panel with tabs: your look, the server's look,
  automatic conversion and stats. Values are chosen from menus; colours come
  from presets or a colour form. Nothing has to be typed.
- Errors are shown privately when nothing was posted yet. An error that replaces
  a public reply removes itself after 15 seconds.

To offer "Change look" again, the bot remembers the address and name of each
audio attachment it converted for one hour, in memory. After that, or after a
restart, it reads the original message again where it can; audio uploaded
straight to a command has to be attached again.

One person may ask for 12 drawn pictures (charts and previews) in 30 seconds.
Past that, stats are shown in words and the look panel without its preview.

Collapsible help topics, overflow menus and colour pickers are recent Discord
components. `DISCORD_LATEST_COMPONENTS=false` replaces them with plain text,
buttons and hex fields.

File commands default to private responses. `public:true` explicitly posts the
result publicly; it does not change visibility of an attachment already posted
in a channel. Commands accept up to five attachments totaling 100 MiB. The bot
allows one active file job and six new jobs per minute per user, per bot worker.
The service shares its two conversion slots with the existing audio endpoints.
Results must fit the interaction's attachment limit. Jobs time out after two
minutes, with a 60-second budget for each document worker. Split PDFs are returned
as one ZIP; ZIP extraction uses the safe name returned by `action:list`.
PDF-to-image and PDF text extraction are available in the browser and Activity.

`POST /tools/file` requires the worker's API token. It downloads only validated
Discord attachments and returns the result bytes directly, with no stored job
history. Native media tools use temporary files, while document tools run in
terminable workers. The pure processing modules in `apps/web/utils/core` are
shared by the browser and Deno service. In production each finished job writes
one usage row; see [Usage statistics](#usage-statistics).

The commands are implemented locally. Starting the real bot connects to Discord
and uploads its commands, so offline checks must use `deno task test` instead.
Keep `DISCORD_ACTIVITY_ENABLED=false` until the portal and hosting are ready.
`WEB_PUBLIC_URL` optionally adds an HTTPS browser-toolbox link to `/tools` and
links to the website's settings, stats and terms pages on other replies.

### Pictures for replies

The worker draws the pictures the bot shows. Both routes need the API token and
take JSON of at most 16 KiB.

- `POST /render/stats` with `{ scope, id, view, title }` returns a 1200 × 704 PNG
  of the usage card and its description in `X-Image-Description`. It reads the
  same totals as `/metrics`, plus one grouped count per month for the monthly
  views. Pictures are kept for a minute (128 entries, 24 MiB) and only while the
  numbers behind them are unchanged.
- `POST /render/look` with `{ look, format }` (`gif` or `png`) draws a look over
  a built-in 2.4-second sound with the same filter as a real conversion. Two
  renders run at once and further ones receive 429; each has 15 seconds and may
  produce 6 MiB. Results are kept by look (96 entries, 48 MiB, six hours).

The card is drawn with `@resvg/resvg-wasm` (MPL-2.0), which needs no system
packages, using only the fonts in `apps/serve/assets/fonts`: Inter (Regular and
SemiBold, from the Inter 4.1 release) and Unbounded Bold, both under the SIL
Open Font License 1.1. Their licence texts are beside them.

### Existing audio conversion

- Two worker jobs at once, including their downloads. Excess requests receive 429.
- Audio input: 100 MiB for bot attachments, 25 MiB through the web gateway.
- Audio duration: 15 minutes maximum; conversion timeout: two minutes.
- Default audio output: 500 × 100 H.264 waveform at 15 fps with 128 kb/s stereo AAC; saved preferences and explicit command options can change it.
- A finished video is kept in memory for ten minutes (24 videos, 64 MiB, at most
  16 MiB each), keyed by the attachment and the look. Asking for the same look
  of the same file again returns it at once with `X-Result-Cache: hit` and is
  not counted as another job.
- Web output: 10 MiB. Bot commands use Discord's interaction-specific attachment
  limit up to a 100 MiB worker ceiling. Automatic replies retain the conservative
  10/50/100 MiB tier fallback when no interaction limit is available.
- Browser image animation is flattened to a single frame. JPEG uses a white
  background for transparency. Resize never enlarges.
- Authenticated gateway processing and sharing: one active job per Discord user, four admitted
  gateway jobs overall and six jobs per user per minute, per server process.

Downloads only accept HTTPS Discord attachment hosts and never follow redirects.
FFmpeg runs on temporary local files with a restricted demuxer/protocol list.
The encoder is killed on cancellation, timeout or output overflow. Temporary
inputs are removed in a `finally` block. Configure host-level temporary-file
cleanup for abnormal process or host termination.

## Automatic conversion per channel

The bot replies to audio attachments with a waveform video. It reads only the
attachment list of a message, never its text, and has no text-prefix commands.
Servers decide where this happens:

`/settings auto-convert` opens a private panel. It shows the server default with
a button to turn it on or off, and one channel at a time: pick the channel from
the menu, then choose **Server default**, **On** or **Off** for it. The panel
opens on the current channel (a thread's parent channel stands in for the
thread). Members without Manage Server can look but not change, and only
managers see the list of channels with their own setting.

The same settings are on the website at `/settings` (sign in with Discord, pick a
server) and in the Activity under **Server settings**. A channel's own setting
wins, then the server default, then the built-in default (on). Threads and forum
posts follow their parent channel. Changing settings needs Manage Server; the
website lists only channels the signed-in member can see. Direct messages always
convert. If the settings service cannot be reached the bot stays silent rather
than convert where a server turned it off. `/generate video` and the message
menu work everywhere regardless.

The website reads a server's roles and channels with `NUXT_DISCORD_BOT_TOKEN`
and needs `<site>/signin` registered as an OAuth2 redirect in the Developer
Portal: every sign-in on the website returns through that one address. Without the bot token, use the bot command instead.

## Usage statistics

A production worker (`ENV=production` with `API` set) records one row in the CMS
collection `conversion_logs` for each thing the bot or the servers do for
someone: time, tool, how it was started, input extension, sizes, media length,
processing time, user ID, server ID and channel ID. File names are no longer
recorded (older rows still have them).

The worker says which it is when it starts: `Usage is recorded in the CMS.`, or
`Usage is not recorded:` with the setting that is in the way. Quotes and a
`# note` after the value are ignored for `ENV`, `ENVIRONMENT`, `SETTINGS_STORE`
and the on/off settings, since most hosts pass them on as part of the value.
Put notes on a line of their own for everything else.
The same sentence is in the answer of `GET /health`, as `usage`.

| What | `tool` | `type` (how it was started) |
| --- | --- | --- |
| Audio to video by the bot | `audio-to-video` | `auto`, `slash`, `menu`, `button` |
| Bot file tools | `image`, `audio`, `video`, `pdf`, `archive`, `text`, `checksum`, `info` | `slash`, `menu`, `button` |
| Song lookup | `recognise` | `slash`, `menu`, `web` |
| "Open in MPEG-V", once the Activity collects the files | `open` | `menu` |
| "Send to chat" and Discord's share dialog | `send` | `activity` |
| A visit to a shared room, when the person leaves | `together` | `activity` |
| A file uploaded with `/share` or to a request | `share` | `slash`, `web` |
| A file asked for with `/request` | `request` | `slash` |
| A voice translation session, when it ends | `translate` | `slash` |
| Audio uploaded to `/api/convert/audio` | `audio-to-video` | `web`, `activity` |
| A tool run on the person's own device | the matching tool above | `web`, `activity` |

A room visit keeps its length in `conversion_time` and the format `none`; the
statistics show it as "Time in shared rooms", apart from processing time. A
voice translation session is kept the same way and shown as "Voice
translation": who started it, the server, the voice channel and how long it
ran. Nothing that was said is recorded.

Tools that run on a person's own device (the website toolbox and the Activity)
are recorded for signed-in accounts unless they switch it off; nobody who is not
signed in is recorded. The page reports the tool, the extension, sizes, media
length and how long the run took, never a name or content. The default is the
constant `recordDeviceToolsByDefault` in `apps/web/utils/core/metrics.ts`; a
choice someone made stays as made when it changes.

| View | Who can see it |
| --- | --- |
| `/stats me`, website `/stats` signed in | The person themselves |
| `/stats server`, website `/stats?guild=ID` | Members with Manage Server, or anyone once the server shares its totals |
| Website `/stats` | Everyone: combined totals only |

Whatever the bot and the servers do is recorded; this cannot be switched off,
because the records are what misuse checks rely on. `/stats options` opens a
panel with switches to share an account's or (for managers) a server's totals by
link, and for an account "Count tools I run on my own device". The website's
Settings page and the Activity's settings have the same switches. The **MPEG-V
stats** user menu shows another person's totals only while they share them.
These choices are kept in the settings store, and the worker reads statistics
from the CMS with short-lived caching. Deleting existing rows is a manual CMS
task.

## Error log

What goes wrong is written to the CMS collection `error_logs`, so that it can
be seen how often, when and why. The worker writes it; the bot and the
website's server hand their reports to the worker (`POST /errors`, with
`API_TOKEN`). Like usage, it is kept only by a production worker.

| Field | What it holds |
| --- | --- |
| `created_at` | When it happened |
| `app` | `bot`, `worker` or `web` |
| `area` | Where: `/share`, `control restyle`, `voice translation`, `POST /generate` |
| `name`, `message`, `detail` | The kind of error, what it said and its trace |
| `code` | A status or error code, where there is one |
| `context` | A few facts that help explain it, as JSON |
| `user_id`, `guild_id`, `channel_id` | Whose request it was and where, when known |
| `host` | Which process |
| `mark` | The same for the same error, whatever numbers its message names: group by it to count |
| `count` | How many times this row stands for |

What is reported: failed commands, buttons, menus and forms; voice translation
failures; requests the worker or the website's server could not answer (5xx),
files the worker could not process (422) and work it turned away because it
was full (429); and anything nobody caught. An account that is blocked being
turned away is not an error.

An error that keeps happening is one row for every ten minutes it goes on,
with its `count`, and at most 60 rows are written in ten minutes. File names,
tokens and the signed part of links are removed before a report is stored,
and message text is never part of one.

`deno task settings:setup` creates the collection. The CMS token needs
permission to create items in it.

## Sharing large files

`/share` and `/request` hand over files that Discord will not take as an
attachment. The bot answers with a link to the website's `/share` page, the
file is uploaded there in pieces of 16 MiB, and the worker keeps it until it
is deleted. The download page is `<site>/f/<id>`.

- `/share` gives the sender a private card with an upload link for their
  account only. When the upload finishes, the worker posts a card with a
  Download button where the command was run. After Discord's 15 minutes for
  replies, the upload page shows the link to paste instead.
- `/request` posts a public card with an "Upload a file" button. Uploading
  needs a Discord sign-in and nothing else. Only the person who asked can
  download the file unless they chose `anyone`. The person who asked gets a
  direct message from the bot when a file arrives. If that cannot be
  delivered, the card in the channel calls them instead, and the file is on
  their request page either way. The first 3 files of a request each bring a
  message; later ones are told about together.
- A file is deleted when its time is up (1 hour, 24 hours or 7 days), after
  its first complete download where that was chosen, when its sender or the
  person who asked deletes it, or when it is taken down. Uploads left
  unfinished for 15 minutes are deleted, and the worker sweeps at start.
- Anyone can report a file from its download page. Each report is logged with
  the command that takes the file down.

Files are kept in an S3-compatible bucket when `SHARE_S3_ENDPOINT`,
`SHARE_S3_BUCKET`, `SHARE_S3_ACCESS_KEY` and `SHARE_S3_SECRET_KEY` are set on
the worker, and in `SHARE_DIR` otherwise. With a bucket, uploads go to it in
parts and downloads come from it in a stream, so a file is never held whole
on the worker, and the facts about each file live in the bucket too. Give
the bucket a rule that removes objects and unfinished uploads after 8 days,
as a safety net. Run one worker per bucket or directory.

The limits are named in `apps/web/utils/core/share.ts` and can be changed
with the `SHARE_` variables in `apps/serve/.env.example`: 2 GiB per file,
20 GiB in all, 3 shares or open requests and 4 GiB a day per account, one
file per request.

`DISCORD_BOT_TOKEN` on the worker is what lets it send the direct message and
keep a request's card up to date after the first 15 minutes. The bot needs an
HTTPS `WEB_PUBLIC_URL`, and the website needs its sign-in set up.

```sh
cd apps/serve
deno task admin shares
deno task admin reports
deno task admin share remove abcdefghijklmnopqrstuvwxyz
```

`shares` lists what is stored, `reports` lists the reports, and
`share remove` deletes a file, or a request with its files, at once.

## Blocking abuse

Blocked accounts and servers are refused by the worker before any download:
commands answer with a terms-of-service notice and automatic conversion stays
silent. Blocks live in the settings database and take effect immediately.

```sh
cd apps/serve
deno task admin block user 123456789012345678 spam uploads
deno task admin block server 234567890123456789
deno task admin unblock user 123456789012345678
deno task admin blocks
```

The worker also exposes `GET /blocks`, `PUT /blocks/{user|guild}/{id}` with an
optional `{"reason"}` and `DELETE` on the same path, all behind the API token.

A block made in the admin workspace is followed by a notice from the bot,
unless the admin switches that off: a direct message to the blocked account, or
to the owner of the blocked server. It says what was blocked, what no longer
works and how to ask for a review in the support server, with the account or
server ID to quote and, if the admin wrote one, a reason for them. The reason
kept with the block is the admin's own note and is never sent. Where a
server's owner takes no direct messages, the notice goes to the server's
community updates channel if it has one the bot can write in; Discord gives
the bot no list of a server's other administrators without the server members
intent. The admin is told what became of the notice, and a notice that cannot
be delivered does not undo the block. It is sent with `NUXT_DISCORD_BOT_TOKEN`.
Blocks made with `deno task admin` or the worker route send nothing. The card
a blocked account or server gets when it uses a command carries the same way
to ask for a review.

## Admin workspace

`/admin` on the website is where the operator watches and runs the service. It
exists only for the Discord accounts named in `NUXT_ADMIN_IDS` (IDs separated
by commas). To everyone else, signed in or not, the page and its API answer
"not found", and with the setting empty there is no admin at all. The page is
not linked anywhere and asks search engines not to list it.

| Section | What it shows | What can be done |
| --- | --- | --- |
| Overview | Servers and account installs as Discord counts them, today's jobs, errors, whether usage is being recorded, the CMS, file storage, running voice translation sessions, and what needs a look | |
| Usage | Recorded jobs per day for 7, 30 or 90 days, with tools, sources and formats. Only real records, never the modelled months | |
| Growth | Servers added and removed and accounts that installed the app or withdrew its access, per day, week or month back to the first record, with the latest events | |
| Misuse | The busiest accounts and servers of the last 24 hours and 7 days, marked when they stand out, the block list, and everything known about one account or server by its ID: totals, latest jobs, installs and errors | Block, with a notice to the account or the server's owner, unblock, make the bot leave a server |
| Files | What file sharing stores, open requests and reports | Remove a file or a request |
| Errors | The error log grouped by kind, the latest rows and the detail of one | |

An account or server stands out from 200 jobs or 5 GB in a day, 1,000 jobs or
20 GB in a week, or a tenth of all jobs once there are enough to judge by. For
servers the marks are three times as high. They are in
`apps/web/utils/core/admin.ts`.

The website's server checks the admin with Discord on every request and then
asks the worker, which serves the views under `/admin/` behind the API token:
`status`, `usage`, `installs`, `errors`, `errors/{id}`, `subject/{user|guild}/{id}`
and `shares`. Only requests on a fixed list are passed on. Each change an admin
makes is written to the website's log with the admin's ID. Names and pictures
for IDs, the install counts and making the bot leave use `NUXT_DISCORD_BOT_TOKEN`;
without it the page shows bare IDs. The worker's CMS token must be allowed to
read `conversion_logs`, `science_installs` and `error_logs`.

### Installs and removals

The bot records every server it joins and leaves in `science_installs`. It
cannot see an account installing the app, so those come from Discord's webhook
events, which `apps/hooks` receives: `APPLICATION_AUTHORIZED` for an account
install and `APPLICATION_DEAUTHORIZED` when an account withdraws the app's
access. Discord does not say whether such an account had installed the app, so
a withdrawal is recorded as just that. Server installs in those events are
left to the bot, so that nothing is counted twice.

To turn it on, give the hooks service `PUBLIC_KEY`, `API` and `CMS_TOKEN`, then
in the Developer Portal open Webhooks, set the service's address as the
endpoint, enable events and select Application Authorized and Application
Deauthorized.

## Saved preferences

The conversion worker keeps personal and server audio-to-video preferences,
per-channel rules, blocks and the stats sharing choice in one settings store. It
holds Discord IDs, selected settings and random revision tokens. It holds no
files, OAuth tokens, display names or conversion history. Translation-session
storage remains separate.

There are two stores behind the same interface (`apps/serve/settingsStore.ts`):

| `SETTINGS_STORE` | Where settings live |
|---|---|
| `cms` | Four plain collections in the CMS: `settings_preferences`, `settings_channels`, `settings_blocks`, `settings_stats`. The default when `API` and `CMS_TOKEN` are both set (`API_TOKEN` stands in where the CMS still shares its token with the worker). |
| `sqlite` | A local file, `apps/serve/.data/settings.sqlite` unless `SETTINGS_DATABASE` moves it. The default otherwise. |

The CMS collections are flat tables with a text key, so moving to another
database later means writing one more adapter with the same eleven methods and
adding a case in `apps/serve/settings.ts`.

To prepare the CMS (the token needs to be allowed to change the data model), and
to copy settings out of an existing SQLite file:

```sh
cd apps/serve
# Copy .env.example to .env first, with API and CMS_TOKEN filled in.
deno task settings:setup --dry-run
deno task settings:setup
deno task settings:import path/to/settings.sqlite --dry-run
deno task settings:import path/to/settings.sqlite
```

Setup only adds what is missing, so run it again after an update: it also adds
newer fields (`settings_stats.record_device`) and brings `conversion_logs` up to
date, with room for every `tool` and `type` value and, where those fields list
choices, the newer ones. Until it has run, the worker keeps going: tools on
people's own devices are not recorded, and a usage record the CMS refuses is
logged and dropped. The import copies a record only when the CMS has nothing for
that owner or channel, so it can be run again safely.

Setup needs a token that may change the data model. The token the worker and the
bot run with day to day (`CMS_TOKEN`) should not be that one. It needs no more
than this, and no access to the CMS's own app:

| Collection | Allowed |
|---|---|
| `settings_preferences`, `settings_channels`, `settings_blocks`, `settings_stats` | read, create, update, delete |
| `conversion_logs` | create, read |
| `science_installs` | create |
| `usage_estimates`, `bot_stats` | read |

A missing permission shows in the worker's log as
`Settings store: GET settings_preferences failed (403)`.

The worker reuses what the CMS answered for `SETTINGS_CACHE_SECONDS` (30 by
default, 0 to ask every time). A save through the worker shows at once; a change
made in the CMS itself shows within that time. While the CMS cannot be reached,
reads fall back to the last known value and saves fail with 503. An account or
server never seen before cannot be checked against the block list during an
outage, so its jobs are refused until the CMS is back.

For SQLite, the file is created automatically on first use and upgraded in place.
Once upgraded, an older worker build refuses to open it. To initialize it without
starting the bot or connecting to Discord:

```sh
cd apps/serve
deno task db:init
```

The local web application's server connects using
`NUXT_PREFERENCES_URL=http://127.0.0.1:3000` and `NUXT_PREFERENCES_TOKEN` set to the
worker's `API_TOKEN`. These credentials never go to the browser. Keep the worker
bound to `HOST=127.0.0.1` for local development; a container's internal network
listener can use `HOST=0.0.0.0`.

Settings apply in this order: built-in defaults, server defaults, personal
overrides, then explicit conversion options. Resetting an individual personal
setting restores inheritance for that field. For example:

`/settings look` and `/settings server` open the panel on the matching tab. Each
of the six settings is a menu that shows the value in use and where it comes
from; choosing **Use the server default** (or built-in default) clears that one
setting. **Custom colour…** opens a form with a colour picker and a hex field.
**Reset all** asks once more before clearing every saved choice.

Personal settings belong to the invoking user. Server edits require Manage
Server or Administrator permission; Activity requests verify membership and
current permissions with Discord before writing. The settings panel is always
private, and every change is checked again when it is saved. Stored defaults apply to `/generate video`, attachment menus,
automatic audio conversion and `/file audio format:waveform`. One-time command
options do not modify saved settings.

In the browser, **Save defaults → This device** stores only appearance options in
localStorage. This is opt-in and can be reset from the same panel. Connect inside
the Activity to load/save personal or server defaults. Browser saves remember
all six displayed options; the bot's panel saves or resets individual fields.
Conversions still run entirely on the device. Discord authorization is needed
only for account/server preferences and sharing, not for local work.

Both stores use revision checks to prevent stale edits from silently overwriting
newer ones. A conflict requires reloading. The SQLite store uses WAL mode and
transactional updates.
Corrupt, unreadable or unsupported database versions fail closed and are never
replaced automatically. Use a persistent directory on one host, not a network
filesystem or separately copied databases across replicas. Back up with SQLite's
online backup facility, or stop the worker before copying the database directory
including any WAL files. On Windows, restrict the directory ACL to the service
account; new Unix files use owner-only permissions. Deno 2.7.7 is the tested
minimum for reliable SQLite closure on Windows.

## Translation session privacy and storage

Every `/translation-sessions` route requires the worker's `API_TOKEN`, including
individual reads. Responses use `Cache-Control: no-store` and do not grant
cross-origin browser access. A session ID is not authorization. Keep this API
internal; a captions frontend must use its own authenticated backend and check
viewer access before returning any session data. Never put the worker token in
browser code. Existing anonymous metadata consumers will now receive 401.

New caption links use full random UUIDs rather than embedded Discord server and
channel IDs. Existing session IDs remain readable by the authenticated bot so
restart recovery still works. The separate caption service controls access to
captions themselves; this repository does not revoke already-shared caption links.

A session keeps the Discord ID of whoever started it (`started_by`), so that
its usage record can be written when it ends.

Set `TRANSLATION_SESSIONS_FILE` to a file on a persistent volume outside the
repository, or an ignored `.data/` directory for local development. Without it,
session tracking remains in memory and does not survive worker restarts.
Use **one worker process per session file**. Multiple replicas need transactional
shared storage, not separate in-memory caches writing the same JSON file.

A worker that restarted without that file no longer knows the sessions still
running on the bot. The bot notices on its next report, registers the session
again with its original start time, and carries on, so the session is still
counted when it ends. What is lost in that case is only the pick-up after the
bot itself restarts, which reads the list from the worker.

The worker serializes initial loading, reads and updates. Each save writes a
complete temporary snapshot beside the destination, flushes it, then replaces
the destination. It publishes the new in-memory state only after saving succeeds.
Save failures return 503, leaving the previous state intact; the bot will not
start a new session after a failed tracking request. Invalid or unreadable
snapshots also return 503 and are never silently replaced with empty state.
Preserve the failing file before repairing or restoring it from backup.

New files use owner-only Unix permissions; on Windows, restrict the containing
directory's ACL to the service account. Maintain backups. A host crash can leave
an incomplete `.translation-sessions-*.tmp` file beside the snapshot; these files
contain private metadata and must not be published. Clean them only while the
worker is stopped. Atomic replacement does not provide cross-host coordination
or a backup against storage-device failure.

## Checks

```sh
deno task test
cd apps/web
npm test
npm run typecheck
npm run build
```

The conversion tests create synthetic audio fixtures in the OS temporary
directory, run real FFmpeg/FFprobe, inspect output codecs and decode the results.
No personal audio, browser captures or local diagnostics belong in this repo.
Session tests cover unauthorized reads, concurrent startup and updates, restart
recovery, corrupt snapshots and failed writes using synthetic data in temporary
directories.

## Deployment

```sh
docker build -t mpeg-v-web apps/web
deno task build:serve
```

Deploy the web gateway separately from the worker. Set the variables from the
two `.env.example` files in the deployment environment. Production Node does not
automatically load `.env`. Keep the conversion worker on the internal network;
only the web application needs a public HTTPS endpoint. Apply ingress body,
connection and rate limits too. The limits in this application are per process,
not a substitute for a distributed quota service.

See [Discord Activity setup](docs/discord-activity.md) for URL mappings, credentials
and client verification. See [service direction](docs/service-direction.md) for
the path towards additional file tools.
