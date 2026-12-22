<script setup lang="ts">
useHead({ title: "MPEG-V | Terms of service" });
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell prose-page">
      <h1>Terms of service</h1>
      <p>Last updated: 22 December 2026</p>
      <p>
        These terms cover the hosted MPEG-V service: the website at mpeg-v.com,
        the Discord Activity and the Discord bot. "We" means the operator of
        MPEG-V. By using MPEG-V you agree to these terms. If you do not agree,
        please do not use it.
      </p>

      <h2>Who can use MPEG-V</h2>
      <p>
        Anyone who is allowed to use Discord under Discord's own terms can use
        MPEG-V. Discord's
        <a href="https://discord.com/terms">terms</a> and
        <a href="https://discord.com/guidelines">guidelines</a> apply alongside
        these terms.
      </p>

      <h2>What the service is</h2>
      <p>MPEG-V is free and provided as is. Limits apply, including:</p>
      <ul>
        <li><p>a file size of up to 100 MiB</p></li>
        <li>
          <p>
            for <code>/share</code> and <code>/request</code>, a file size of
            up to 2 GiB, a few shared files per account at a time, and a
            daily amount per account
          </p>
        </li>
        <li><p>audio of up to 15 minutes</p></li>
        <li><p>a queue, so a job may have to wait its turn</p></li>
        <li><p>rate limits per person</p></li>
      </ul>
      <p>
        Features may change or be withdrawn, and we do not promise that the
        service will be available at any given time.
      </p>
      <p>
        Paid features may be added later. If they are, they will come with
        their own separate terms.
      </p>

      <h2>Your files</h2>
      <p>
        You keep all rights to your files. You must have the right to use
        whatever you convert.
      </p>
      <p>
        The bot posts its output to Discord where you asked for it. The
        <NuxtLink to="/privacy">privacy policy</NuxtLink> explains how files
        and records are handled.
      </p>
      <p>
        A file sent with <code>/share</code> or to a <code>/request</code> is
        stored only so that it can be downloaded, and is deleted when its
        time is up, at most 7 days later. It is not a backup: keep your own
        copy. Share only what you may share, and only with people who want
        it. Whoever has the link to a shared file can download it.
      </p>
      <p>
        We do not check what is in a shared file. Open files only from people
        you trust. A file can be reported from its download page, and we may
        delete any file and block the account that uploaded it.
      </p>

      <h2>Acceptable use</h2>
      <p>Do not use MPEG-V for any of the following:</p>
      <ul>
        <li><p>illegal content</p></li>
        <li><p>content that infringes other people's rights</p></li>
        <li><p>malware</p></li>
        <li><p>harassment</p></li>
        <li>
          <p>attempts to overload the service, scrape it or bypass its limits</p>
        </li>
        <li><p>automation that floods the bot</p></li>
        <li>
          <p>
            attempts to access other people's data or the private parts of the
            service
          </p>
        </li>
      </ul>

      <h2>Server managers</h2>
      <p>
        If you manage a server, you are responsible for how the bot is
        configured there, for example where automatic conversion is turned on.
      </p>

      <h2>Enforcement</h2>
      <p>
        We may refuse service to an account or a whole server that breaks
        these terms. A blocked account or server gets no replies from the bot.
      </p>
      <p>
        If you think a block is a mistake, you can appeal in the
        <a href="https://discord.gg/UeZ3KEbUUm">support server</a>.
      </p>

      <h2>Open source</h2>
      <p>
        The code is public on
        <a href="https://github.com/veryCrunchy/mpeg-v">GitHub</a>. Its licence
        covers the code. These terms cover the hosted service.
      </p>

      <h2>No warranty and limited liability</h2>
      <p>
        MPEG-V comes with no warranty. We do not promise that it will work for
        every file or that a result will be what you expected.
      </p>
      <p>
        Keep your own copies of your files. MPEG-V is not a place to store
        them.
      </p>
      <p>
        Our liability for loss or damage from using MPEG-V, or from not being
        able to use it, is limited to the extent the law allows.
      </p>

      <h2>Changes to these terms</h2>
      <p>
        We may update these terms. The date at the top shows when they last
        changed. If you keep using MPEG-V after a change, you accept the
        updated terms.
      </p>

      <h2>Contact</h2>
      <p>
        For questions, ask in the
        <a href="https://discord.gg/UeZ3KEbUUm">support server</a> or open an
        issue on
        <a href="https://github.com/veryCrunchy/mpeg-v">GitHub</a>.
      </p>
      <p><NuxtLink to="/workspace">Back to the toolbox →</NuxtLink></p>
    </main>
    <SiteFooter />
  </div>
</template>
