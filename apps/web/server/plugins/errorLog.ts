import { serverReport, sendReport } from "../utils/errorLog";

// Requests this server could not answer go to the error log the worker keeps.
export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook("error", (error, context) => {
    const config = useRuntimeConfig();
    sendReport(config, serverReport(error, context?.event));
  });
});
