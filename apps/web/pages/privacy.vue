<script setup lang="ts">
useHead({ title: "MPEG-V | Privacy policy" });
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell prose-page">
      <h1>Privacy policy</h1>
      <p>Last updated: 21 December 2026</p>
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
          <p>The bot does not read, store or log the text of messages.</p>
        </li>
        <li>
          <p>
            For each job the bot completes, we store a small usage record with
            no file names, file contents or message text. You can turn this
            off.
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
        on your device. Files are not uploaded for conversion, there is no
        automatic server fallback, and no usage of these tools is recorded.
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
        Choosing "Share in Discord" uploads that one output file to Discord.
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
        For each job the bot completes (an automatic conversion, a slash
        command or a message menu action) we store one record. It contains:
      </p>
      <ul>
        <li><p>the date and time</p></li>
        <li><p>which tool ran and how it was started</p></li>
        <li><p>the input file's format (the extension only)</p></li>
        <li><p>the input size and the output size</p></li>
        <li><p>the media length and the processing time</p></li>
        <li><p>your Discord user ID</p></li>
        <li>
          <p>
            the server ID (or a marker for direct messages) and the channel ID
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
        to show public totals, to plan capacity and to investigate abuse.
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
        To stop new records for your account everywhere, run
        <code>/stats options recording:false</code> or use the Stats page. A
        server manager can do the same for a server.
      </p>
      <p>
        Turning recording off does not delete earlier records. To have your
        records deleted, ask in the
        <a href="https://discord.gg/UeZ3KEbUUm">support server</a> or open an
        issue on
        <a href="https://github.com/veryCrunchy/mpeg-v">GitHub</a>. Deletion
        requests are handled manually.
      </p>
      <p>
        There is no automatic expiry today. Records are kept until they are
        deleted on request.
      </p>

      <h2>Install records</h2>
      <p>
        When the bot is added to or removed from a server, we record the server
        ID, the server owner's user ID and the date.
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
            statistics choices: the account or server ID and the recording and
            sharing switches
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
        The Settings and Stats pages and the Activity ask Discord for your
        basic identity and your server list (the <code>identify</code> and
        <code>guilds</code> scopes). We use them to check who you are and which
        servers you can manage.
      </p>
      <p>
        The access token is held in page memory only. It is not put in cookies
        or browser storage, and it is gone when you leave or reload the page.
      </p>
      <p>
        To show a server's channels on the Settings page, the site reads that
        server's role and channel list from Discord using the bot's own access.
        It shows you only the channels you can see. That list is not stored.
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
  </div>
</template>
