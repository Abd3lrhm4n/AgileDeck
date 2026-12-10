import type { Env } from "../env";

export const DIRECTORY_OBJECT_NAME = "directory";

/** The single Room Directory Durable Object (control plane only; never on the live room path). */
export function getDirectory(env: Pick<Env, "ROOM_DIRECTORY">) {
  return env.ROOM_DIRECTORY.get(env.ROOM_DIRECTORY.idFromName(DIRECTORY_OBJECT_NAME));
}
