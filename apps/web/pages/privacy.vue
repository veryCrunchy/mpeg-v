<script setup lang="ts">
useHead({ title: "MPEG-V | Privacy policy" });
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell prose-page">
      <h1>Privacy policy</h1>
      <p>Last updated: 24 December 2026</p>
      <p>
        MPEG-V is a file toolbox with three parts: this website (mpeg-v.com), a
        Discord Activity and a Discord bot. The website and the Activity work
        on files on your own device. The bot works on Discord attachments on a
        server. This page explains what each part does with your files and what
        we record. "We" means the operator of MPEG-V.
      </p>

      <h2>The short version</h2>
      <ul>
        <li>
          <p>
            Tools on the website and in the Activity run on your device. Your
            files are not uploaded for conversion.
          </p>
        </li>
        <li>
          <p>
            The bot downloads the attachment it is asked to process, returns
            the result to Discord and deletes its temporary copy. It keeps no
            file library.
          </p>
        </li>
        <li>
          <p>
            A file sent with <code>/share</code> or to a
            <code>/request</code> is the one kind we store: for a short, fixed
            time, so that it can be downloaded, and then it is deleted.
          </p>
        </li>
        <li>
          <p>The bot does not read, store or log the text of messages.</p>
        </li>
        <li>
          <p>
            For everything the bot and our servers do for you, we store a
            small usage record with no file names, file contents or message
            text. This cannot be turned off, because we use the records to
            detect misuse.
          </p>
        </li>
        <li>
          <p>
            While you are signed in, each run of a tool on your own device is
            counted too, without the file or its name. This is on unless you
            turn it off in Settings. Without a sign-in nothing is counted.
          </p>
        </li>
        <li>
          <p>
            We do not sell personal data, show ads or use your files or records
            to train machine-learning models.
          </p>
        </li>
      </ul>

      <h2>Website toolbox and Discord Activity</h2>
      <p>
        Image, audio, video, PDF, archive, text and checksum processing happen
        on your device. Files are not uploaded for conversion, and there is
        no automatic server fallback. Finding a song is the one tool that
        needs our server, and it is described below.
      </p>
      <p>
        If you are signed in with Discord, each finished run of these tools is
        counted. The page tells our server which tool ran, the kind of file
        (the extension only), the input and output sizes, the media length
        where there is one, how long the run took and whether it was the
        website or the Activity. The file, its name and its contents stay on
        your device. This is on unless you turn it off, with "Count tools on
        my device" on the
        <NuxtLink to="/settings?view=you">Settings page</NuxtLink>, in the
        Activity's settings or in <code>/stats options</code>. If you are not
        signed in, nothing is counted. The Activity signs you in when it
        connects to Discord.
      </p>
      <p>
        The media and PDF tools download their processing software from this
        site the first time you use them. That sends software to your device.
        It does not send your files anywhere. Your browser may cache the
        software for later use.
      </p>
      <p>
        Choosing "Save defaults for this device" stores your appearance options
        in this browser's local storage and nowhere else.
      </p>
      <p>
        Two actions in the Activity send a file somewhere, and only when you
        press them:
      </p>
      <ul>
        <li>
          <p>
            "Send to chat" uploads that one result to our server, which passes
            it to Discord. The bot posts it in the channel where the Activity
            is open and names your account as the sender. Before posting, we
            look up your roles and the channel's permissions and check the
            block list. The file is held in memory for the request and is not
            kept afterwards.
          </p>
        </li>
        <li>
          <p>
            Discord's share dialog uploads that one result to Discord through
            our server in the same way, and Discord then asks you where to
            post it.
          </p>
        </li>
      </ul>
      <p>
        "Open in MPEG-V" in Discord brings a message's attachments into the
        Activity. The bot notes which attachments you picked, in memory only,
        for up to 10 minutes, or 3 minutes once the Activity has collected
        them. For a message that has no files, the words of the message are
        noted the same way and opened as a text file; they are not stored
        or logged. The Activity then fetches the files from Discord through our
        server, because it cannot reach Discord's file addresses directly.
        The server passes the bytes along without storing them.
      </p>
      <p>
        Sending a file to chat, sharing it and collecting attachments are
        things our server does for you, so each is stored as a usage record,
        without file names.
      </p>

      <h2>Working together</h2>
      <p>
        The shared room in the Activity lets the people in a call draw on
        boards and write documents together. Everything put in a room passes
        through our server, which relays it to the others in the same room.
        Pictures and PDF pages you add are made smaller on your device first,
        and only the result is shared.
      </p>
      <p>
        A room is held in the server's memory while someone is in it, and for
        up to 5 minutes after the last person leaves so that a dropped
        connection does not lose the work. Then it is gone. Rooms are not
        written to storage and their contents are not logged. When you leave,
        one usage record is made of how long you were in the room. It does
        not say which room it was or what was in it.
      </p>
      <p>
        Joining needs a Discord sign-in. We ask Discord who is taking part in
        the Activity and check the block list, and ask Discord again every 2
        minutes while the room is open. Others in the room see your Discord
        display name and profile picture, what you add or change, and where
        your pointer and text cursor are. Each shape on a board carries the
        Discord ID of the person who made it.
      </p>
      <p>
        A board or document started in chat with <code>/board</code> or
        <code>/document</code> is different in one way: it is saved. A few
        seconds after a change, and when the last person leaves, our server
        writes it into the message the bot posted: a board as a picture and a
        board file, a document as a Markdown file. Those files are kept by
        Discord, in that message, where everyone who can read the chat can
        open them. They carry no Discord IDs. Deleting the message removes
        them. When someone presses Join later, our server reads the files
        back from the message. We keep no copy outside the room in memory.
      </p>
      <p>
        For such a room our worker also remembers, in memory only and for up
        to a day, which message it belongs to, who pressed Join and, for 15
        minutes, the key Discord gave for editing that message. The picture
        of a board is drawn by the browser of one person in the room. Starting
        a board or document makes one usage record, without its name.
      </p>

      <h2>Discord bot: your files</h2>
      <p>
        The bot downloads the attachment from Discord, processes it and returns
        the result to Discord. Media is processed using temporary files. PDF,
        archive and text tools work in memory.
      </p>
      <p>
        Temporary input files are deleted when the job finishes, fails or is
        cancelled. If the server crashes in the middle of a job, temporary
        files can be left behind for the host to clean up.
      </p>
      <p>
        There is no file library, and we do not keep the contents of your
        files. File commands reply privately unless you choose a public result.
      </p>
      <p>
        So that the buttons under a result keep working, the bot remembers the
        Discord address of the attachment it converted for up to an hour, and
        which files it sent in a result for up to 10 minutes, in memory only.
        The server also keeps a finished waveform video in memory for up to 10
        minutes, so that switching back to a look you already tried does not
        convert the audio again.
      </p>

      <h2>Shared and requested files</h2>
      <p>
        <code>/share</code> and <code>/request</code> are for files too large
        to attach in Discord. The file is uploaded on this website, and we
        store it until it is deleted. Uploading needs a Discord sign-in, so
        that whoever receives a file can see who it is from.
      </p>
      <p>
        The file is kept in object storage that we run ourselves. With it we
        store its name and size, the Discord ID and display name of the
        person who shared or asked for it and of the person who uploaded it,
        the server and channel the command was run in, and when it will be
        deleted.
      </p>
      <p>A file is deleted:</p>
      <ul>
        <li>
          <p>
            when its time is up: 1 hour, 24 hours or 7 days after the upload,
            as chosen with the command. It is 24 hours when nothing is chosen
          </p>
        </li>
        <li>
          <p>
            after the first complete download, where that was chosen. This is
            the default in a private chat, and for a requested file that only
            the person who asked may download
          </p>
        </li>
        <li>
          <p>
            when the person who uploaded it, or the person who asked for it,
            deletes it
          </p>
        </li>
        <li><p>when we remove it after a report</p></li>
      </ul>
      <p>
        An upload that stops halfway is deleted after 15 minutes without
        progress. As a safety net, the storage removes anything older than 8
        days by itself.
      </p>
      <p>
        Anyone who has the link to a shared file can download it, without
        signing in. The link is long and random. A requested file can be
        downloaded only by the person who asked for it, signed in with
        Discord, unless they chose to let anyone with the link download it.
      </p>
      <p>
        The bot posts a card in Discord with the file's name and size, who it
        is from and when it will be deleted. When a file arrives for a
        request, the bot also tells the person who asked in a direct message.
        If that cannot be delivered, it tells them in the channel the request
        was made in.
      </p>
      <p>
        We do not open or scan these files. Anyone can report one from its
        download page. A report stores the reason, any details you add, your
        Discord ID if you are signed in, and the Discord IDs of the uploader
        and the server. Your network address is not stored with it. We read
        reports ourselves, and may delete the file and block the account.
      </p>
      <p>
        Each share, request and upload makes a usage record like any other
        job. It has the file's size and extension, and never its name or
        contents.
      </p>

      <h2>Finding a song</h2>
      <p>
        "What song is this?", <code>/recognise</code> and "Find this song" in
        the toolbox look a recording up in a music database. From the toolbox
        this uploads the file to our server, and it needs a Discord sign-in.
        The file is deleted when the request ends.
      </p>
      <p>
        We ask two services, and neither is sent the sound itself. Both
        receive a fingerprint: a short code worked out from the sound, from
        which the sound cannot be rebuilt.
        <a href="https://acoustid.org/">AcoustID</a> receives a fingerprint
        of the first two minutes and the length of the file.
        <a href="https://www.shazam.com/">Shazam</a> receives fingerprints of
        up to 36 seconds from the middle of the file. Neither receives the
        file name, your Discord ID or anything else about you.
      </p>
      <p>
        When a song is found, our server fetches its cover picture from Apple
        or from the <a href="https://coverartarchive.org/">Cover Art Archive</a>
        and passes it on with the answer, so your browser does not contact
        them.
      </p>
      <p>
        To link a found song to its own page, our server asks
        <a href="https://www.deezer.com/">Deezer</a>, and Spotify and YouTube
        where we have set them up, for the page of that song. They receive the
        song's title and artist or its recording code, and nothing about you
        or your file. The links under a result open other sites only when you
        choose one.
      </p>
      <p>
        Each lookup is stored as a usage record like any other job, including
        lookups from the website. The record does not say which song was
        found.
      </p>

      <h2>Discord bot: messages</h2>
      <p>
        The bot uses Discord's Message Content intent for one thing: converting
        audio automatically. To do that, it looks at the attachment list of
        messages posted in channels it can see, to spot audio files (mp3, aac,
        wav, flac, m4a, ogg and opus).
      </p>
      <p>
        It does not read, store or log the text of messages. It ignores
        messages from bots and webhooks.
      </p>
      <p>
        People with the Manage Server permission can turn automatic conversion
        off for the whole server
        or for single channels with <code>/settings auto-convert</code>, on the
        <NuxtLink to="/settings">Settings page</NuxtLink> or in the Activity.
        When it is off, audio posted in that channel is left alone. Threads
        follow their parent channel.
      </p>

      <h2>Usage records</h2>
      <p>
        We store one record for each thing the bot or our servers do for you:
        an automatic conversion, a slash command, a message menu action or a
        button, a song lookup, a file shared with <code>/share</code> or
        asked for with <code>/request</code>, a file sent to chat or shared from the
        Activity, attachments collected with "Open in MPEG-V", each visit
        to a shared room, and each voice translation session you start. Each run of a tool on your own device makes a
        record too, unless you have turned that off. A record contains:
      </p>
      <ul>
        <li><p>the date and time</p></li>
        <li><p>which tool ran and how it was started</p></li>
        <li><p>the input file's format (the extension only)</p></li>
        <li><p>the input size and the output size</p></li>
        <li>
          <p>
            the media length and the processing time, or for a shared room
            or a voice translation session how long it lasted
          </p>
        </li>
        <li><p>your Discord user ID</p></li>
        <li>
          <p>
            the server ID (or a marker where there is no server) and the
            channel ID, where there is one
          </p>
        </li>
      </ul>
      <p>
        Records do not contain file names, file contents or message text. One
        exception: records made before this version of the policy can also
        contain the original file name of converted audio.
      </p>
      <p>
        We use these records to show people and servers their own statistics,
        to show public totals, to plan capacity, and to detect and investigate
        misuse and breaches of the
        <NuxtLink to="/terms">terms of service</NuxtLink>. For that reason
        recording what the bot and our servers do cannot be switched off for
        an account or a server. Counting the tools on your own device can:
        see "Your choices".
      </p>

      <h2>Error records</h2>
      <p>
        When something fails, we keep a record of it so that we can find and
        fix the cause. A record contains the date and time, the command or
        page it happened in and the error itself. Where it happened while
        handling your request, it also contains your Discord user ID and the
        server and channel IDs. Error records do not contain file names, file
        contents or message text.
      </p>

      <h2>Who can see statistics</h2>
      <ul>
        <li>
          <p>
            You can see your own statistics with <code>/stats me</code> or on
            the <NuxtLink to="/stats">Stats page</NuxtLink> after signing in.
          </p>
        </li>
        <li>
          <p>
            People with the Manage Server permission can see their server's
            totals, including how many people used the bot and the busiest
            channels. They never see who did what.
          </p>
        </li>
        <li>
          <p>
            The Stats page publicly shows combined totals for everyone. These
            are counts only.
          </p>
        </li>
        <li>
          <p>
            An account or a server can choose to share its totals with anyone
            who has the link. This is off by default, and shared totals never
            include names or channels.
          </p>
        </li>
      </ul>

      <h2>Your choices</h2>
      <p>
        You choose who can see your totals: <code>/stats options</code>, the
        Settings page and the Activity all have the sharing switch, and it is
        off until you turn it on.
      </p>
      <p>
        You choose whether the tools you run on your own device are counted.
        "Count tools on my device" is in the same three places, and it is on
        until you turn it off. Turning it off stops new records of those
        tools. It does not delete earlier ones, and it does not change what
        is recorded when the bot or our servers do something for you.
      </p>
      <p>
        To have your records deleted, ask in the
        <a href="https://discord.gg/UeZ3KEbUUm">support server</a> or open an
        issue on
        <a href="https://github.com/veryCrunchy/mpeg-v">GitHub</a>. Deletion
        requests are handled manually. Using the bot again after that creates
        new records.
      </p>
      <p>
        There is no automatic expiry today. Records are kept until they are
        deleted on request.
      </p>

      <h2>Install records</h2>
      <p>
        When the bot is added to or removed from a server, we record the server
        ID, the server owner's user ID and the date. When the app is installed
        on an account, or an account withdraws the app's access, we record the
        account's user ID and the date.
      </p>

      <h2>Saved settings</h2>
      <p>If you or a server manager save settings, we store:</p>
      <ul>
        <li>
          <p>
            personal and server audio-to-video defaults: the Discord ID, the
            chosen settings and an edit revision
          </p>
        </li>
        <li>
          <p>
            per-channel automatic conversion settings: the server ID, the
            channel ID and whether it is on or off
          </p>
        </li>
        <li>
          <p>
            statistics choices: the account or server ID, whether its totals
            are shared and, for an account, whether tools on its own device
            are counted
          </p>
        </li>
      </ul>
      <p>
        Resetting settings removes the record. Backups may keep older copies
        until they expire.
      </p>

      <h2>Blocks</h2>
      <p>
        If an account or a server is barred for breaking the
        <NuxtLink to="/terms">terms of service</NuxtLink>, we keep its ID, a
        short reason and the date so the block can be enforced.
      </p>

      <h2>Signing in with Discord</h2>
      <p>
        The Settings, Stats and file sharing pages and the Activity ask Discord for your
        basic identity and your server list (the <code>identify</code> and
        <code>guilds</code> scopes). We use them to check who you are and which
        servers you can manage.
      </p>
      <p>
        When you sign in on the website, the server stores your Discord sign-in
        in one encrypted cookie, <code>mpegv_session</code>. Scripts cannot
        read it, and it is sent only to the site's sign-in routes. It lasts 30
        days from your last visit and is removed when you sign out, which also
        asks Discord to revoke it. Your browser also keeps a marker,
        <code>mpeg-v.signed-in</code>, that only says you have signed in
        before.
      </p>
      <p>
        The Activity sets no cookie. Its access token is held in page memory
        and is gone when the Activity closes.
      </p>
      <p>
        To show a server's channels on the Settings page, the site reads that
        server's role and channel list from Discord using the bot's own access.
        It shows you only the channels you can see. That list is not stored.
      </p>

      <h2>Kept in your browser</h2>
      <p>
        To tell you how long a conversion will take, the toolbox remembers how
        fast your device did earlier ones. It keeps one number per kind of
        work, such as MP4 video or ZIP, under <code>mpeg-v.speed.v1</code> in
        your browser's storage. It holds no file names, sizes or contents, it
        is never sent to us, and clearing the site's data removes it.
      </p>
      <p>
        Once you have signed in, the toolbox also remembers whether counting
        tools on your device is on or off for your account, under
        <code>mpeg-v.device-tools</code>, so that it does not ask our server
        after every run. It holds a yes or no and a time, and signing out of
        the website removes it.
      </p>

      <h2>Discord and other parties</h2>
      <p>
        MPEG-V works through Discord, so Discord processes your messages,
        attachments and sign-in under
        <a href="https://discord.com/privacy">its own policies</a>.
      </p>
      <p>
        We do not sell personal data. We do not show ads. We do not use your
        files or records to train machine-learning models.
      </p>
      <p>The records described on this page live on infrastructure we operate.</p>

      <h2>Changes and contact</h2>
      <p>
        We update this page when our practices change. The date at the top
        shows when it last changed.
      </p>
      <p>
        For questions or requests, ask in the
        <a href="https://discord.gg/UeZ3KEbUUm">support server</a> or open an
        issue on
        <a href="https://github.com/veryCrunchy/mpeg-v">GitHub</a>. The rules
        for using MPEG-V are in the
        <NuxtLink to="/terms">terms of service</NuxtLink>.
      </p>
      <p><NuxtLink to="/workspace">Back to the toolbox →</NuxtLink></p>
    </main>
    <SiteFooter />
  </div>
</template>
