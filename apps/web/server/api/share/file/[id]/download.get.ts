import {
  clientKey,
  downloadHeaders,
  downloadSlots,
  openDownload,
  shareId,
  shareService,
  visitorLimit,
} from "../../../../utils/share";

/**
 * Streams a stored file from the worker to the browser. Always a plain
 * download: the worker sends it as an attachment of no particular type, so
 * it can never render as a page from this site. Range requests are passed
 * on, which is what lets a broken download resume.
 */
export default defineEventHandler(async (event) => {
  const id = shareId(getRouterParam(event, "id"));
  const client = clientKey(event);
  // Resuming and download managers ask several times for one file.
  visitorLimit.take(`download:${client}`, 60);
  const release = downloadSlots.take(client);
  try {
    // Stop reading from the worker when the browser goes away.
    const stop = new AbortController();
    event.node.res.once("close", () => stop.abort());
    const grant = getQuery(event).g;
    const response = await openDownload(
      shareService(useRuntimeConfig(event)),
      id,
      {
        range: getHeader(event, "range"),
        ifRange: getHeader(event, "if-range"),
        grant: typeof grant === "string" ? grant : undefined,
      },
      stop.signal,
    );
    setResponseStatus(event, response.status);
    for (const name of downloadHeaders) {
      const value = response.headers.get(name);
      if (value) setHeader(event, name, value);
    }
    if (!response.body) {
      release();
      return null;
    }
    return await sendStream(event, response.body).finally(release);
  } catch (error) {
    release();
    // Someone who followed the link in a browser gets the page that explains,
    // not a bare error.
    if (isError(error) && (getHeader(event, "accept") ?? "").includes("text/html")) {
      return sendRedirect(event, `/f/${id}`, 303);
    }
    throw error;
  }
});
