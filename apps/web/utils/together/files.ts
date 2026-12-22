/**
 * Which files a shared room can open. Kept free of imports, so the toolbox can
 * ask without loading the room.
 */
type Named = { name: string; type: string };

/** Markdown and plain text become documents. */
export const isRoomText = (file: Named) =>
  /\.(md|markdown|txt|text)$/i.test(file.name) || file.type === "text/plain" ||
  file.type === "text/markdown";

/** Pictures and PDFs go on a board. */
export const isRoomPicture = (file: Named) =>
  (file.type.startsWith("image/") && file.type !== "image/svg+xml") ||
  file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/** A board saved from a room opens as a board again. */
export const isRoomBoard = (file: Named) => /\.mvboard$/i.test(file.name);

export const opensInRoom = (file: Named) =>
  isRoomBoard(file) || isRoomText(file) || isRoomPicture(file);

// "Board 2 of 3.mvboard" is a part of "Board".
const stem = (name: string) =>
  name.replace(/\.[^.]+$/, "").replace(/ \d+ of \d+$/, "").toLowerCase();
/**
 * Of files that arrive together, the ones a room should open in place of the
 * toolbox: the boards, without the pictures that only show what a board
 * looked like when it was sent. Nothing when there is no board among them.
 */
export function roomBoards<T extends Named>(files: T[]): { boards: T[]; rest: T[] } {
  const boards = files.filter(isRoomBoard);
  const drawn = new Set(boards.map((file) => stem(file.name)));
  return {
    boards,
    rest: files.filter((file) =>
      !isRoomBoard(file) && !(file.type.startsWith("image/") && drawn.has(stem(file.name)))
    ),
  };
}
