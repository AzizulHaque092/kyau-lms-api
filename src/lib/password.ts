import { randomInt } from "node:crypto";
import bcrypt from "bcrypt";
import { env } from "../config/env";

const ROUNDS = env.NODE_ENV === "test" ? 4 : 12;

export const hashPassword = (password: string) => bcrypt.hash(password, ROUNDS);
export const verifyPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

// Compared against when no user matches, so response time doesn't reveal which accounts exist.
export const dummyHash = bcrypt.hashSync("no-such-user", ROUNDS);

// No 0/O, 1/l/I: the admin may read the password out or write it on paper.
const ALPHABET = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** e.g. "k7Qm-x9Ta-4pRw": 12 random characters, about 70 bits. */
export function generateTemporaryPassword() {
  const pick = () => ALPHABET[randomInt(ALPHABET.length)];
  return Array.from({ length: 3 }, () => Array.from({ length: 4 }, pick).join("")).join("-");
}

// A random 70-bit password can't be guessed however fast the hash is, so a lower cost is
// safe here and lets an import of 1000 users finish in seconds instead of minutes.
// The user's own password, chosen at first login, gets the full cost.
const TEMPORARY_ROUNDS = env.NODE_ENV === "test" ? 4 : 8;
export const hashTemporaryPassword = (password: string) => bcrypt.hash(password, TEMPORARY_ROUNDS);
