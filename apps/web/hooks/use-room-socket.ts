"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { INITIAL_CONNECTION_STATE, RoomConnection } from "@/lib/room-client";
import type { ConnectionState } from "@/types/room";

const getServerSnapshot = (): ConnectionState => INITIAL_CONNECTION_STATE;

/**
 * Connects the current component tree to one room. The connection lives outside React, so
 * rendering never owns socket state; remount the consumer with a new `key` to change rooms.
 */
export function useRoomSocket(roomCode: string): { state: ConnectionState; connection: RoomConnection } {
  const [connection] = useState(() => new RoomConnection({ roomCode }));
  const state = useSyncExternalStore(connection.subscribe, connection.getState, getServerSnapshot);

  useEffect(() => {
    connection.start();
    // Skip the remaining backoff as soon as the browser reports that the network is back.
    const handleOnline = () => connection.reconnect();
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
      connection.stop();
    };
  }, [connection]);

  return { state, connection };
}
