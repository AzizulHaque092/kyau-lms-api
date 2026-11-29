import bcrypt from "bcrypt";
import { env } from "../config/env";

const ROUNDS = env.NODE_ENV === "test" ? 4 : 12;

export const hashPassword = (password: string) => bcrypt.hash(password, ROUNDS);
export const verifyPassword = (password: string, hash: string) => bcrypt.compare(password, hash);

// Compared against when no user matches, so response time doesn't reveal which accounts exist.
export const dummyHash = bcrypt.hashSync("no-such-user", ROUNDS);
