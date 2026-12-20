import {
  SESSION_MODE,
  getStoredToken,
  getStoredSessionWallet,
  getCsrfToken,
  onTokenRotated,
  onAuthInvalid,
} from "./client";
import { isStoredTokenExpired } from "./auth";
import { shortAddress } from "@/lib/stellar/units";

let rotations = 0;
let invalidNotices = 0;

onTokenRotated(() => {
  rotations++;
});
onAuthInvalid(() => {
  invalidNotices++;
});

export interface SessionSnapshot {
  mode: string;
  hasToken: boolean;
  tokenExpired: boolean;
  hasCsrf: boolean;
  socketAuthenticated: boolean;
  confirmedWalletShort: string | null;
  tokenRotations: number;
  authInvalidNotices: number;
}

/** Booleans, counts, mode and a shortened wallet only — never tokens or session ids. */
export function sessionSnapshot(socketAuthenticated: boolean): SessionSnapshot {
  const token = getStoredToken();
  const wallet = getStoredSessionWallet();
  return {
    mode: SESSION_MODE,
    hasToken: Boolean(token),
    tokenExpired: Boolean(token) && isStoredTokenExpired(),
    hasCsrf: Boolean(getCsrfToken()),
    socketAuthenticated,
    confirmedWalletShort: wallet ? shortAddress(wallet) : null,
    tokenRotations: rotations,
    authInvalidNotices: invalidNotices,
  };
}
