/** The bot's install link, or an empty string when no application is configured. */
export function useInstallUrl() {
  const config = useRuntimeConfig();
  return computed(
    () =>
      config.public.discordInstallUrl ||
      (config.public.discordClientId
        ? `https://discord.com/oauth2/authorize?client_id=${config.public.discordClientId}&scope=bot%20applications.commands&permissions=34816`
        : ""),
  );
}
